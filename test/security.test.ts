import assert from 'node:assert/strict'
import { test } from 'node:test'
import { collectSecurityIntel } from '../src/security.js'

/** One pkt-line: 4 hex length chars (self-included) + payload + newline. */
const pkt = (line: string): string => `${(line.length + 5).toString(16).padStart(4, '0')}${line}\n`

const shaInstalled = 'a'.repeat(40)
const shaCandidate = 'b'.repeat(40)
const refs = [
  pkt('# service=git-upload-pack'),
  '0000',
  pkt(`${shaInstalled} refs/tags/1.2.3`),
  pkt(`${shaCandidate} refs/tags/1.2.4`),
].join('')

test('collectSecurityIntel warns per repo state and folds commit findings in', async () => {
  const original = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const href = String(input)
    if (href.includes('github.com')) {
      if (href.includes('owner/private-repo')) return { ok: false, status: 404 } as Response
      return { ok: true, text: async () => refs } as Response
    }
    if (href.includes('api.osv.dev')) {
      if (!href.includes('querybatch')) return { ok: true, json: async () => ({}) } as Response // entry: no GIT ranges
      const queries = (JSON.parse(String(init?.body)) as { queries: readonly { commit?: string }[] }).queries
      const results = queries.map((query) => (query.commit === shaInstalled ? { vulns: [{ id: 'CVE-1' }] } : {}))
      return { ok: true, json: async () => ({ results }) } as Response
    }
    return { ok: false, status: 500 } as Response // removed list: fails open
  }) as typeof fetch
  try {
    const intel = await collectSecurityIntel(
      [
        {
          id: 'pub.a',
          displayName: 'A',
          installedVersion: '1.2.3',
          availableVersion: '1.2.4',
          releasedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'pub.b',
          displayName: 'B',
          installedVersion: '0.1.0',
          availableVersion: '0.2.0',
          releasedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'pub.c',
          displayName: 'C',
          installedVersion: '2.0.0',
          availableVersion: '2.1.0',
          releasedAt: '2026-01-01T00:00:00Z',
        },
        {
          id: 'pub.d',
          displayName: 'D',
          installedVersion: '3.0.0',
          availableVersion: '3.1.0',
          releasedAt: '2026-01-01T00:00:00Z',
        },
      ],
      [
        {
          id: 'pub.a',
          displayName: 'A',
          version: '1.2.3',
          prerelease: false,
          repository: 'https://github.com/owner/repo-a',
          extensionPath: '/nonexistent',
        },
        { id: 'pub.b', displayName: 'B', version: '0.1.0', prerelease: false, extensionPath: '/nonexistent' },
        {
          id: 'pub.c',
          displayName: 'C',
          version: '2.0.0',
          prerelease: false,
          repository: 'https://github.com/owner/private-repo',
          extensionPath: '/nonexistent',
        },
        {
          id: 'pub.d',
          displayName: 'D',
          version: '3.0.0',
          prerelease: false,
          repository: 'https://gitlab.com/owner/repo-d',
          extensionPath: '/nonexistent',
        },
      ],
      'test-agent',
    )
    assert.deepEqual(intel.updates.find((update) => update.id === 'pub.a')?.installedVulns, [
      { id: 'CVE-1', severity: undefined },
    ])
    assert.equal(intel.updates.find((update) => update.id === 'pub.a')?.malicious, undefined)
    assert.equal(intel.updates.find((update) => update.id === 'pub.b')?.installedVulns, undefined)
    assert.equal(intel.repoWarnings.get('pub.b'), 'missing')
    assert.equal(intel.repoWarnings.get('pub.c'), 'private')
    assert.equal(intel.repoWarnings.get('pub.d'), 'outside-github')
    assert.equal(intel.repoWarnings.has('pub.a'), false)
    assert.deepEqual(intel.removed, [])
  } finally {
    globalThis.fetch = original
  }
})

test('collectSecurityIntel keeps wrong-component and other-repo CVEs off an extension', async () => {
  const shaCli = '1'.repeat(40)
  const shaCliNext = '2'.repeat(40)
  const shaExt = '3'.repeat(40)
  const shaExtNext = '4'.repeat(40)
  const shaOldExt = '5'.repeat(40)
  const shaFork = '6'.repeat(40)
  // Live OSV behavior (2026-12-03): the CLI tag commit of sst/opencode sits in
  // every range, the extension's own `vscode-v*` commits in none.
  const byCommit: ReadonlyMap<string, readonly string[]> = new Map([
    [shaCli, ['CVE-2026-22812', 'CVE-2026-22813', 'CVE-2026-79403', 'CVE-2026-8765']],
    [shaCliNext, ['CVE-2026-22812', 'CVE-2026-22813', 'CVE-2026-79403', 'CVE-2026-8765']],
    [shaOldExt, ['CVE-2026-22812']],
    [shaFork, ['CVE-2026-79403', 'CVE-2026-8765']],
  ])
  const git = (repo: string) => ({ affected: [{ ranges: [{ type: 'GIT', repo }] }] })
  const entries: ReadonlyMap<string, unknown> = new Map([
    ['CVE-2026-22812', git('https://github.com/anomalyco/opencode')],
    ['CVE-2026-22813', git('https://github.com/anomalyco/opencode')],
    ['CVE-2026-79403', git('https://github.com/kilo-org/kilocode')],
    ['CVE-2026-8765', git('https://github.com/kilo-org/kilocode')],
  ])
  const refsBySlug: ReadonlyMap<string, readonly string[]> = new Map([
    // monorepo: bare tags are the CLI, the extension lives under `vscode-`
    [
      'sst/opencode',
      [
        pkt(`${shaCli} refs/tags/v1.0.0`),
        pkt(`${shaCliNext} refs/tags/v1.0.1`),
        pkt(`${shaExt} refs/tags/vscode-v1.0.0`),
        pkt(`${shaExtNext} refs/tags/vscode-v1.0.1`),
        pkt(`${shaOldExt} refs/tags/vscode-v0.9.0`),
      ],
    ],
    ['owner/fork-ext', [pkt(`${shaFork} refs/tags/v1.0.0`)]],
  ])

  const original = globalThis.fetch
  globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
    const href = String(input)
    const slug = /github\.com\/([^/]+\/[^/]+)\.git/.exec(href)?.[1]
    if (slug) return { ok: true, text: async () => `0000${(refsBySlug.get(slug) ?? []).join('')}0000` } as Response
    if (href.includes('querybatch')) {
      const queries = (JSON.parse(String(init?.body)) as { readonly commit?: string }[]).queries
      const results = queries.map((query) => {
        const ids = query.commit ? byCommit.get(query.commit) : undefined
        return ids ? { vulns: ids.map((id) => ({ id })) } : {}
      })
      return { ok: true, json: async () => ({ results }) } as Response
    }
    if (href.includes('api.osv.dev')) {
      const id = href.split('/').pop() ?? ''
      return { ok: true, json: async () => entries.get(id) ?? {} } as Response
    }
    return { ok: false, status: 500 } as Response
  }) as typeof fetch
  try {
    const update = (id: string, from: string, to: string, repository: string) => ({
      update: {
        id,
        displayName: id,
        installedVersion: from,
        availableVersion: to,
        releasedAt: '2026-01-01T00:00:00Z',
      } as const,
      installed: {
        id,
        displayName: id,
        version: from,
        prerelease: false,
        repository,
        extensionPath: '/nonexistent',
      } as const,
    })
    const rows = [
      update('pub.opencode', '1.0.0', '1.0.1', 'https://github.com/sst/opencode'),
      update('pub.old-ext', '0.9.0', '0.9.1', 'https://github.com/sst/opencode'),
      update('pub.fork-ext', '1.0.0', '1.0.1', 'https://github.com/owner/fork-ext'),
    ]
    const intel = await collectSecurityIntel(
      rows.map((row) => row.update),
      rows.map((row) => row.installed),
      'test-agent',
    )
    const byId = (id: string) => intel.updates.find((candidate) => candidate.id === id)
    // the reported false positives: no active CVE on installed or candidate
    assert.equal(byId('pub.opencode')?.installedVulns, undefined)
    assert.equal(byId('pub.opencode')?.malicious, undefined)
    // only the repo's own CVE filed against `vscode-v0.9.0`; the kilocode pair is not history
    assert.equal(byId('pub.opencode')?.pastVulns, 1)
    // an older extension release whose own tag IS in the range: still reported
    // (entry repo `anomalyco/opencode`, manifest says `sst/opencode`)
    assert.deepEqual(byId('pub.old-ext')?.installedVulns, [{ id: 'CVE-2026-22812', severity: undefined }])
    // a shared fork commit files another repo's CVE: dropped by the entry's repo
    assert.equal(byId('pub.fork-ext')?.installedVulns, undefined)
  } finally {
    globalThis.fetch = original
  }
})
