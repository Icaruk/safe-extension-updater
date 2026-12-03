/**
 * Live OSV.dev + GitHub checks against an extension whose CVEs are filed
 * against its source repository. Real network, real data: run with
 * `npm run test:live` (OSV_LIVE=1); the offline suite skips this. OSV
 * contents evolve, so assertions stay on stable facts (an id is present,
 * a count is at least N), not full lists.
 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { fetchOsvActive, fetchOsvActiveEntries, fetchOsvReport } from '../src/gallery/osv.js'
import { extensionTags, fetchRepoTags, tagShas } from '../src/gallery/repo.js'
import { collectSecurityIntel } from '../src/security.js'

const live = process.env.OSV_LIVE === '1'
const userAgent = 'safe-extension-updater-live-test'

const slug = 'shd101wyy/vscode-markdown-preview-enhanced'
const extId = 'shd101wyy.markdown-preview-enhanced'
const affectedVersion = '0.8.18' // tag commit affected by known CVEs
const affectedCve = 'CVE-2026-11422' // 0.8.x code injection, filed against the repo
const pastCve = 'CVE-2022-45026' // single-commit GIT range: only a historical tag reaches it
const cleanVersion = '0.8.40'

test(`live: ${extId} known CVEs via the repo identity`, { skip: !live }, async () => {
  const { status, tags } = await fetchRepoTags(slug, userAgent)
  assert.equal(status, undefined)
  assert.ok(tags.size > 80)

  const affected = tagShas(tags, affectedVersion)
  assert.ok(affected !== undefined)
  const clean = tagShas(tags, cleanVersion) ?? []

  // 1. The Marketplace identity alone finds nothing here: these CVEs are
  //    GIT-range records, reachable only through the commit identity.
  const [pkg] = await fetchOsvActiveEntries('VSCode', [{ name: extId, version: affectedVersion }], userAgent)
  assert.equal(pkg, undefined)

  // 2. The affected version's tag commit carries its CVEs ("Must update").
  const installedFindings = await fetchOsvActive(
    [extId],
    new Map([[extId, affectedVersion]]),
    userAgent,
    new Map([[extId, affected]]),
  )
  const ids = installedFindings.get(extId) ?? []
  assert.ok(ids.includes(affectedCve), `expected ${affectedCve} in [${ids.join(', ')}]`)
  assert.ok(ids.length >= 5)

  // 3. The union over every tag commit surfaces past CVEs that no version
  //    query can reach (this also exercises chunking: > 100 commits).
  const history = [...new Set(tags.values())]
  const union = await fetchOsvActive(
    [extId],
    new Map([[extId, affectedVersion]]),
    userAgent,
    new Map([[extId, history]]),
  )
  const unionIds = union.get(extId) ?? []
  assert.ok(unionIds.includes(pastCve), `expected ${pastCve} in [${unionIds.join(', ')}]`)

  // 4. Report: the clean candidate is not blocked and past findings count.
  const report = await fetchOsvReport(
    [extId],
    new Map([[extId, cleanVersion]]),
    userAgent,
    new Map([[extId, history]]),
    new Map([[extId, clean]]),
  )
  assert.equal(report.active.get(extId), undefined)
  assert.ok((report.pastCount.get(extId) ?? 0) >= 2)
})

const opencodeSlug = 'sst/opencode'
const opencodeExtId = 'sst-dev.opencode'
const reportedCves = ['CVE-2026-22812', 'CVE-2026-22813', 'CVE-2026-79403', 'CVE-2026-8765']

test(`live: ${opencodeExtId} is not blamed for the CLI's CVEs`, { skip: !live }, async () => {
  const { status, tags } = await fetchRepoTags(opencodeSlug, userAgent)
  assert.equal(status, undefined)

  // 1. The reported trap, still in place upstream: the CLI tag commit of the
  //    same version number does sit in those GIT ranges (the kilocode pair
  //    through commits shared before the fork). If this stops holding, the
  //    fixture no longer exercises the bug.
  const cli = tagShas(tags, '1.0.0') ?? []
  assert.ok(cli.length > 0, 'CLI tag v1.0.0 expected')
  const cliFindings =
    (await fetchOsvActive([opencodeExtId], new Map(), userAgent, new Map([[opencodeExtId, cli]]))).get(opencodeExtId) ??
    []
  assert.ok(
    reportedCves.some((cve) => cliFindings.includes(cve)),
    `expected one of ${reportedCves.join(', ')} in [${cliFindings.join(', ')}]`,
  )

  // 2. The extension component's own tags exist alongside the CLI ones.
  const ext = extensionTags(tags)
  assert.equal(tags.get('v1.0.0'), cli[0])
  assert.notEqual(ext.get('v1.0.0'), cli[0], 'vscode-v1.0.0 is a different commit')
  assert.ok(tagShas(ext, '1.0.1'))

  // 3. End to end, as the extension runs it: nothing active on installed or
  //    candidate, so the one-click install is not blocked.
  const intel = await collectSecurityIntel(
    [
      {
        id: opencodeExtId,
        displayName: 'OpenCode',
        installedVersion: '1.0.0',
        availableVersion: '1.0.1',
        releasedAt: '2026-01-01T00:00:00Z',
      },
    ],
    [
      {
        id: opencodeExtId,
        displayName: 'OpenCode',
        version: '1.0.0',
        prerelease: false,
        repository: `https://github.com/${opencodeSlug}`,
        extensionPath: '/nonexistent',
      },
    ],
    userAgent,
  )
  const update = intel.updates[0]
  assert.equal(update?.installedVulns, undefined)
  assert.equal(update?.malicious, undefined)
  assert.equal(intel.repoWarnings.size, 0)
})
