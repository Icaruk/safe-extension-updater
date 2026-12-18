import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  chunk,
  entryRepos,
  fetchOsvActive,
  fetchOsvReport,
  filterByRepo,
  foldFindings,
  parseOsvBatch,
} from '../src/gallery/osv.js'

const live: unknown = JSON.parse(
  '{"results":[{"vulns":[{"id":"MAL-2026-5161","modified":"2026-06-02T12:15:51.000880Z"},{"id":"MAL-2026-5162","modified":"2026-06-02T12:15:50.952766Z","database_specific":{"severity":"HIGH"}}]},{"vulns":[{"id":"MAL-2026-5162"}]},{},{}]}',
)

test('parseOsvBatch maps hits and leaves empty results undefined', () => {
  const parsed = parseOsvBatch(live)
  assert.deepEqual(parsed[0], [
    { id: 'MAL-2026-5161', severity: 'MALWARE' },
    { id: 'MAL-2026-5162', severity: 'HIGH' },
  ])
  assert.deepEqual(parsed[1], [{ id: 'MAL-2026-5162', severity: 'MALWARE' }])
  assert.equal(parsed[2], undefined)
  assert.equal(parsed[3], undefined)
})

test('parseOsvBatch tolerates garbage payloads without throwing', () => {
  assert.deepEqual(parseOsvBatch(undefined), [])
  assert.deepEqual(parseOsvBatch('nope'), [])
  assert.deepEqual(parseOsvBatch({}), [])
  assert.deepEqual(parseOsvBatch({ results: [null, 'x', { vulns: [null, {}, { id: 3 }, { id: 'MAL-1' }] }] }), [
    undefined,
    undefined,
    [{ id: 'MAL-1', severity: 'MALWARE' }],
  ])
})

test('foldFindings dedups across identities and skips failed slots', () => {
  const folded = foldFindings([
    {
      extId: 'a.b',
      findings: [
        { id: 'CVE-1', severity: undefined },
        { id: 'CVE-2', severity: 'HIGH' },
      ],
    },
    { extId: 'a.b', findings: undefined }, // one identity failed: the other still reports
    {
      extId: 'a.b',
      findings: [
        { id: 'CVE-2', severity: 'HIGH' },
        { id: 'CVE-3', severity: undefined },
      ],
    },
    { extId: 'c.d', findings: [] },
  ])
  assert.deepEqual(folded.get('a.b'), [
    { id: 'CVE-1', severity: undefined },
    { id: 'CVE-2', severity: 'HIGH' },
    { id: 'CVE-3', severity: undefined },
  ])
  assert.equal(folded.has('c.d'), false)
  assert.equal(folded.size, 1)
})

test('foldFindings keeps a single identity and handles empty input', () => {
  assert.deepEqual(foldFindings([{ extId: 'a.b', findings: [{ id: 'MAL-1', severity: undefined }] }]).get('a.b'), [
    { id: 'MAL-1', severity: undefined },
  ])
  assert.deepEqual(foldFindings([]), new Map())
})

test('chunk splits at the OSV batch cap', () => {
  assert.deepEqual(chunk([]), [])
  assert.deepEqual(chunk([1, 2, 3]), [[1, 2, 3]])
  assert.deepEqual(chunk(Array.from({ length: 100 }, (_, i) => i).map(String)).length, 1)
  const hundredOne = chunk(Array.from({ length: 101 }, (_, i) => i))
  assert.deepEqual([hundredOne.length, hundredOne[0]?.length, hundredOne[1]?.length], [2, 100, 1])
})

/** One OSV query as sent over the wire: a commit slot or a package slot. */
type WireQuery = { readonly commit?: string; readonly package?: { readonly name?: string; readonly version?: string } }

/** Stub globalThis.fetch with a key → ids table; works in any call order. */
function stubOsv(table: ReadonlyMap<string, readonly string[]>): () => void {
  const original = globalThis.fetch
  const keyOf = (query: WireQuery): string =>
    query.commit !== undefined ? `commit:${query.commit}` : `pkg:${query.package?.name}|${query.package?.version ?? ''}`
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    if (!String(url).includes('querybatch')) return { ok: true, json: async () => ({}) } as Response // entry: no GIT ranges
    const body = JSON.parse(String(init?.body)) as { queries: readonly WireQuery[] }
    const results = body.queries.map((query) => {
      const ids = table.get(keyOf(query))
      return ids ? { vulns: ids.map((id) => ({ id })) } : {}
    })
    return { ok: true, json: async () => ({ results }) } as Response
  }) as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

test('fetchOsvActive reports repo-only CVEs the package slot misses', async () => {
  const restore = stubOsv(
    new Map([['commit:31bc248f1cde8dada598b3cb345e68528c5446c9', ['CVE-2026-11422', 'CVE-2022-45025']]]),
  )
  try {
    const ext = 'shd101wyy.markdown-preview-enhanced'
    const found = await fetchOsvActive(
      [ext],
      new Map([[ext, '0.8.18']]),
      'test-agent',
      new Map([[ext, ['31bc248f1cde8dada598b3cb345e68528c5446c9']]]),
    )
    assert.deepEqual(found.get(ext), [
      { id: 'CVE-2026-11422', severity: undefined },
      { id: 'CVE-2022-45025', severity: undefined },
    ])
  } finally {
    restore()
  }
})

test('fetchOsvReport folds identities and counts past findings', async () => {
  const installedSha = '31bc248f1cde8dada598b3cb345e68528c5446c9'
  const restore = stubOsv(
    new Map([
      [`commit:${'f'.repeat(40)}`, ['CVE-2022-45026']], // historical tag only: past
      [`commit:${installedSha}`, ['CVE-2026-11422']], // also historical for the candidate
      [`commit:${'e'.repeat(40)}`, ['CVE-2026-9999']], // candidate tag: active
    ]),
  )
  try {
    const ext = 'demo.ext'
    const report = await fetchOsvReport(
      [ext],
      new Map([[ext, '1.2.0']]),
      'test-agent',
      new Map([[ext, ['f'.repeat(40), installedSha]]]),
      new Map([[ext, ['e'.repeat(40)]]]),
    )
    assert.deepEqual(report.active.get(ext), [{ id: 'CVE-2026-9999', severity: undefined }])
    assert.equal(report.pastCount.get(ext), 2) // CVE-2022-45026 + CVE-2026-11422
  } finally {
    restore()
  }
})

/** Live OSV entries (2026-12-03), trimmed to the fields the validator reads. */
const OPENCODE = 'https://github.com/anomalyco/opencode'
const KILOCODE = 'https://github.com/kilo-org/kilocode'
const git = (repo: string) => ({ type: 'GIT', repo })
const entries: ReadonlyMap<string, unknown> = new Map([
  ['CVE-2026-22812', { id: 'CVE-2026-22812', affected: [{ ranges: [git(OPENCODE)] }] }],
  ['CVE-2026-22813', { id: 'CVE-2026-22813', affected: [{ ranges: [git(OPENCODE)] }] }],
  ['CVE-2026-79403', { id: 'CVE-2026-79403', affected: [{ ranges: [git(KILOCODE)] }] }],
  ['CVE-2026-8765', { id: 'CVE-2026-8765', affected: [{ ranges: [git(KILOCODE)] }] }],
  [
    'MAL-2026-5161',
    {
      id: 'MAL-2026-5161',
      affected: [{ package: { ecosystem: 'VSCode', name: 'pub.a' }, ranges: [{ type: 'ECOSYSTEM' }] }],
    },
  ],
])

function stubEntries(fail = false): () => void {
  const original = globalThis.fetch
  globalThis.fetch = (async (url: unknown) => {
    const id = String(url).split('/').pop() ?? ''
    if (!entries.has(id)) return { ok: false, status: 500 } as Response
    return { ok: true, json: async () => (fail ? {} : entries.get(id)) } as Response
  }) as typeof fetch
  return () => {
    globalThis.fetch = original
  }
}

const allFour = [...entries.keys()].slice(0, 4)

test('entryRepos collects GIT repos and ignores package entries or garbage', () => {
  assert.deepEqual(entryRepos(entries.get('CVE-2026-22812')), new Set(['sst/opencode'])) // known rename
  assert.equal(entryRepos(entries.get('MAL-2026-5161')), undefined)
  assert.equal(entryRepos(undefined), undefined)
  assert.equal(entryRepos({ affected: 'x' }), undefined)
})

test('filterByRepo drops other repos, honors renames and passes package entries', async () => {
  const restore = stubEntries()
  try {
    const kept = await filterByRepo(
      new Map([
        ['pub.a', allFour], // declared as sst/opencode: keeps the opencode pair
        ['pub.b', allFour],
        ['pub.c', [...allFour, 'MAL-2026-5161']], // no declared repository: nothing to check against
      ]),
      new Map([
        ['pub.a', 'sst/opencode'],
        ['pub.b', 'kilo-org/kilocode'],
      ]),
      'test-agent',
    )
    assert.deepEqual(kept.get('pub.a'), ['CVE-2026-22812', 'CVE-2026-22813'])
    assert.deepEqual(kept.get('pub.b'), ['CVE-2026-79403', 'CVE-2026-8765'])
    assert.deepEqual(kept.get('pub.c'), [...allFour, 'MAL-2026-5161'])
  } finally {
    restore()
  }
})

test('filterByRepo fails open when an entry cannot be read', async () => {
  const originalWarn = console.warn
  console.warn = () => {}
  const restore = stubEntries(true)
  try {
    const kept = await filterByRepo(
      new Map([['pub.a', ['CVE-2026-79403']]]),
      new Map([['pub.a', 'owner/other']]),
      'test-agent',
    )
    assert.deepEqual(kept.get('pub.a'), ['CVE-2026-79403'])
  } finally {
    restore()
    console.warn = originalWarn
  }
})
