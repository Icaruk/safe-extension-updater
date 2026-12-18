/**
 * OSV.dev lookup for editor extensions. Verified live 2026-11-04/11-09:
 * - ecosystem `VSCode` holds OpenSSF Malicious-Packages `MAL-*` entries; a
 *   plain `VSCode` query also returns open-vsx-qualified ones.
 * - MAL entries pin exact `versions` lists, so querying WITH the candidate
 *   version yields only entries affecting it (active); querying without a
 *   version yields every entry ever filed (all). past = all − active.
 * - advisories filed against the source repository are GIT-range records
 *   with no package field: they only match `{"commit": "<sha>"}` queries
 *   (ecosystem "GitHub" does not exist in OSV). Every extension is queried
 *   under both identities, Marketplace id and repo tag commits, and the
 *   findings are merged and deduplicated by OSV id.
 * - Marketplace-only incidents (e.g. the Cursor `anthropic.claude-code`
 *   2.1.313 backdoor) are NOT covered by OSV.
 */

import { asString, isRecord } from '../core/narrow.js'
import { fetchJson } from './http.js'
import { repoReference } from './repo.js'

const OSV_BATCH_URL = 'https://api.osv.dev/v1/querybatch'
const OSV_ENTRY_URL = 'https://api.osv.dev/v1/vulns'
const TIMEOUT_MS = 10_000
const BATCH_SIZE = 100

/** Ecosystems we query: `VSCode` for the extension itself, `npm` for bundled dependencies. */
export type OsvEcosystem = 'VSCode' | 'npm'

/**
 * One OSV finding: id plus the source's severity rating. GHSA records carry
 * `database_specific.severity` (CRITICAL/HIGH/MODERATE/LOW); MAL-* entries
 * (OpenSSF malicious packages) carry none and are rated MALWARE; CVE-only
 * imports have none (undefined).
 * ponytail: no CVSS base-score math for CVE-only records; add a calculator
 * if those need a rating.
 */
export interface OsvFinding {
  readonly id: string
  readonly severity: string | undefined
}

export interface OsvReport {
  /** entries affecting the candidate version, per extension id */
  readonly active: ReadonlyMap<string, readonly OsvFinding[]>
  /** filed entries that do NOT affect the candidate version */
  readonly pastCount: ReadonlyMap<string, number>
}

/** Per-query OSV findings; undefined when that query returned nothing. */
export function parseOsvBatch(payload: unknown): (readonly OsvFinding[] | undefined)[] {
  if (typeof payload !== 'object' || payload === null) return []

  const results = (payload as Record<string, unknown>)['results']
  if (!Array.isArray(results)) return []

  return results.map((entry) => {
    if (!isRecord(entry)) return undefined

    const vulns = entry['vulns']
    if (!Array.isArray(vulns)) return undefined

    const findings = vulns.flatMap((vuln): OsvFinding[] => {
      if (!isRecord(vuln)) return []
      const id = asString(vuln['id'])
      if (!id) return []
      const specific = vuln['database_specific']
      const rated = isRecord(specific) ? asString(specific['severity']) : undefined
      // MAL-* entries (OpenSSF malicious packages) carry no rating: badge them as malware.
      return [{ id, severity: rated ?? (id.startsWith('MAL-') ? 'MALWARE' : undefined) }]
    })

    return findings.length > 0 ? findings : undefined
  })
}

/**
 * Union of finding lists per extension id, deduplicated by OSV id. This
 * is how the two identities merge: slots with undefined (a failed or
 * empty identity) contribute nothing, and ids found by both appear once.
 */
export function foldFindings(
  pairs: readonly { readonly extId: string; readonly findings: readonly OsvFinding[] | undefined }[],
): ReadonlyMap<string, readonly OsvFinding[]> {
  const folded = new Map<string, Map<string, OsvFinding>>()

  for (const { extId, findings } of pairs) {
    if (!findings?.length) continue
    const byId = new Map(folded.get(extId))
    for (const finding of findings) byId.set(finding.id, finding)

    folded.set(extId, byId)
  }

  return new Map([...folded].map(([extId, byId]): [string, OsvFinding[]] => [extId, [...byId.values()]]))
}

/** Split a batch into POSTable chunks; OSV caps querybatch at 100 entries. */
export function chunk<T>(items: readonly T[]): T[][] {
  const chunks: T[][] = []

  for (let index = 0; index < items.length; index += BATCH_SIZE) chunks.push(items.slice(index, index + BATCH_SIZE))

  return chunks
}

async function queryBatch(
  queries: readonly unknown[],
  userAgent: string,
): Promise<(readonly OsvFinding[] | undefined)[]> {
  const batches = await Promise.all(
    chunk(queries).map((part) =>
      fetchJson(
        OSV_BATCH_URL,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': userAgent },
          body: JSON.stringify({ queries: part }),
          signal: AbortSignal.timeout(TIMEOUT_MS),
        },
        'OSV query failed',
      ),
    ),
  )

  return batches.flatMap(parseOsvBatch)
}

/**
 * Repos known under two names: the manifest `repository` against the
 * repo an OSV entry points at. Both directions resolve to the first slug.
 */
const REPO_ALIASES: ReadonlyMap<string, string> = new Map([['anomalyco/opencode', 'sst/opencode']])

function canonicalRepo(slug: string): string {
  const lower = slug.toLowerCase()
  return REPO_ALIASES.get(lower) ?? lower
}

/**
 * Repos an OSV entry files GIT ranges against; undefined when it has
 * none (package entries are pinned by name+version and pass as they are).
 */
export function entryRepos(payload: unknown): ReadonlySet<string> | undefined {
  if (!isRecord(payload)) return undefined

  const affected = payload['affected']
  if (!Array.isArray(affected)) return undefined

  const repos = new Set<string>()
  for (const item of affected) {
    if (!isRecord(item) || !Array.isArray(item['ranges'])) continue
    for (const range of item['ranges']) {
      if (!isRecord(range) || range['type'] !== 'GIT') continue
      const ref = repoReference(range['repo'])
      if (ref.kind === 'github') repos.add(canonicalRepo(ref.slug))
    }
  }

  return repos.size > 0 ? repos : undefined
}

/**
 * Keep an extension's findings that really target it: an entry with GIT
 * ranges counts only for those repos, one without counts for everyone.
 * Entries that cannot be fetched fail open.
 */
export async function filterByRepo(
  idLists: ReadonlyMap<string, readonly string[]>,
  repoSlugs: ReadonlyMap<string, string | undefined>,
  userAgent: string,
): Promise<Map<string, readonly string[]>> {
  const unique = [...new Set([...idLists.values()].flat())]
  const repos = new Map<string, ReadonlySet<string> | undefined>()
  await Promise.all(
    unique.map(async (id) => {
      try {
        repos.set(
          id,
          entryRepos(
            await fetchJson(
              `${OSV_ENTRY_URL}/${id}`,
              {
                headers: { Accept: 'application/json', 'User-Agent': userAgent },
                signal: AbortSignal.timeout(TIMEOUT_MS),
              },
              'OSV entry failed',
            ),
          ),
        )
      } catch (error) {
        console.warn(`extension-updater: OSV entry ${id} failed`, error)
      }
    }),
  )

  const kept = new Map<string, readonly string[]>()
  for (const [extId, ids] of idLists) {
    const slug = repoSlugs.get(extId)
    const target = slug ? canonicalRepo(slug) : undefined
    const keptIds = ids.filter((id) => {
      const entry = repos.get(id)
      return entry === undefined || target === undefined || entry.has(target)
    })
    if (keptIds.length > 0) kept.set(extId, keptIds)
  }
  return kept
}

/** One batch slot: which extension a query belongs to, whatever identity it targets. */
type Slot = { readonly extId: string; readonly query: unknown }

/** Commit-identity slots: one `{"commit": sha}` query per repo tag sha. */
function commitSlots(ids: readonly string[], commits: ReadonlyMap<string, readonly string[]>): Slot[] {
  return ids.flatMap((id) => (commits.get(id) ?? []).map((sha) => ({ extId: id, query: { commit: sha } as const })))
}

/** Pair batch slots with their query results, keeping the extension each belongs to. */
function zip(slots: readonly Slot[], results: (readonly OsvFinding[] | undefined)[]) {
  return slots.map((slot, index) => ({ extId: slot.extId, findings: results[index] }))
}

/** An id list per extension, for the repo validation pass. */
function idsOf(findingsByExt: ReadonlyMap<string, readonly OsvFinding[]>): Map<string, readonly string[]> {
  return new Map([...findingsByExt].map(([extId, findings]) => [extId, findings.map((finding) => finding.id)]))
}

/** Keep the findings whose OSV id survived repo validation. */
function keepValidated(
  findingsByExt: ReadonlyMap<string, readonly OsvFinding[]>,
  validated: ReadonlyMap<string, readonly string[]>,
): Map<string, readonly OsvFinding[]> {
  const kept = new Map<string, readonly OsvFinding[]>()
  for (const [extId, findings] of findingsByExt) {
    const keep = validated.get(extId)
    if (!keep) continue
    const found = findings.filter((finding) => keep.includes(finding.id))
    if (found.length > 0) kept.set(extId, found)
  }
  return kept
}

/**
 * Active OSV entries for explicit name+version pairs; result array is
 * parallel to the entries, undefined = no finding.
 */
export async function fetchOsvActiveEntries(
  ecosystem: OsvEcosystem,
  entries: readonly { readonly name: string; readonly version: string | undefined }[],
  userAgent: string,
): Promise<(readonly OsvFinding[] | undefined)[]> {
  if (entries.length === 0) return []
  return queryBatch(
    entries.map((entry) => ({ package: { name: entry.name, ecosystem }, version: entry.version })),
    userAgent,
  )
}

/**
 * Two batch calls (all entries + version-filtered), each including the
 * repo-identity commit slots, then folded per extension. past = union of
 * everything ever filed − union affecting the candidate.
 */
export async function fetchOsvReport(
  ids: readonly string[],
  versions: ReadonlyMap<string, string>,
  userAgent: string,
  historyCommits: ReadonlyMap<string, readonly string[]> = new Map(),
  candidateCommits: ReadonlyMap<string, readonly string[]> = new Map(),
  repoSlugs: ReadonlyMap<string, string | undefined> = new Map(),
): Promise<OsvReport> {
  if (ids.length === 0) return { active: new Map(), pastCount: new Map() }

  const pkgAll: Slot[] = ids.map((id) => ({ extId: id, query: { package: { name: id, ecosystem: 'VSCode' } } }))
  const history = commitSlots(ids, historyCommits)
  const candidate = commitSlots(ids, candidateCommits)
  const pkgActive: Slot[] = ids.map((id) => ({
    extId: id,
    query: { package: { name: id, ecosystem: 'VSCode' }, version: versions.get(id) },
  }))

  const [all, active] = await Promise.all([
    queryBatch(
      [...pkgAll, ...history].map((slot) => slot.query),
      userAgent,
    ),
    queryBatch(
      [...pkgActive, ...candidate].map((slot) => slot.query),
      userAgent,
    ),
  ])

  const activeMap = foldFindings(zip([...pkgActive, ...candidate], active))
  const everyMap = foldFindings(zip([...pkgAll, ...history], all))

  // One entry fetch per OSV id: active and filed lists are validated together.
  const merged = new Map<string, readonly string[]>()
  for (const map of [everyMap, activeMap]) {
    for (const [extId, findings] of map) {
      const set = new Set(merged.get(extId))
      for (const finding of findings) set.add(finding.id)
      merged.set(extId, [...set])
    }
  }
  const validated = await filterByRepo(merged, repoSlugs, userAgent)
  const keptActive = keepValidated(activeMap, validated)
  const pastCount = new Map<string, number>()

  for (const [id, keep] of validated) {
    const nowIds = new Set((keptActive.get(id) ?? []).map((finding) => finding.id))
    const past = keep.filter((osvId) => !nowIds.has(osvId)).length
    if (past > 0) pastCount.set(id, past)
  }

  return { active: keptActive, pastCount }
}

/**
 * Active entries for one version map (e.g. INSTALLED versions), including
 * the repo-identity commit slots: these say "must update".
 */
export async function fetchOsvActive(
  ids: readonly string[],
  versions: ReadonlyMap<string, string>,
  userAgent: string,
  installedCommits: ReadonlyMap<string, readonly string[]> = new Map(),
  repoSlugs: ReadonlyMap<string, string | undefined> = new Map(),
): Promise<ReadonlyMap<string, readonly OsvFinding[]>> {
  const pkg: Slot[] = ids.map((id) => ({
    extId: id,
    query: { package: { name: id, ecosystem: 'VSCode' }, version: versions.get(id) },
  }))
  const commits = commitSlots(ids, installedCommits)

  if (pkg.length === 0 && commits.length === 0) return new Map()

  const results = await queryBatch(
    [...pkg, ...commits].map((slot) => slot.query),
    userAgent,
  )

  const findingsByExt = foldFindings(zip([...pkg, ...commits], results))
  return keepValidated(findingsByExt, await filterByRepo(idsOf(findingsByExt), repoSlugs, userAgent))
}
