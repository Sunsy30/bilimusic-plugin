import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'
import {PROTOCOL_VERSION, TESTBED_CONTRACT} from '../../src/index.js'

const REPO_ROOT = fileURLToPath(new URL('../../../../', import.meta.url))
const MATRIX_PATH = join(REPO_ROOT, 'docs', 'testbed-compatibility.md')
const README_PATH = join(REPO_ROOT, 'packages', 'plugin-testbed-client', 'README.md')
const PACKAGE_JSON_PATH = join(REPO_ROOT, 'packages', 'plugin-testbed-client', 'package.json')

const CONTRACT_METHODS = [
  'shutdown',
  'state',
  'install',
  'activate',
  'deactivate',
  'reload',
  'uninstall',
  'catalog.expire',
  'catalog.revoke',
  'resolvePackage',
  'patchInstall',
  'eval'
] as const

const CAPABILITY_BITS = ['executablePlugins', 'blob', 'mcp', 'eval', 'audit', 'frontendCdp'] as const

// Shared scenario IDs from the host scenarios.json fixture. Keep in sync with
// docs/testbed-compatibility.md §3 and the client test names that reference them.
const SHARED_SCENARIOS = [
  'auth-token-rotation',
  'busy-single-session',
  'resolve-package-adjacent-binary',
  'resolve-timeout-late-frame',
  'install-idempotent-changed-false',
  'state-after-revoke',
  'eval-hide-deep-oracle',
  'eval-result-too-large',
  'spawn-ready-timeout-cleanup',
  'shutdown-exit-code',
  'launch-single-instance-dual-task'
] as const

function readText(path: string): string {
  return readFileSync(path, 'utf8')
}

function hasTableRow(document: string, firstCell: string): boolean {
  return document.split('\n').some(line => line.startsWith(`| \`${firstCell}\``))
}

describe('testbed compatibility matrix (contract)', () => {
  const matrix = readText(MATRIX_PATH)
  const readme = readText(README_PATH)
  const packageJson = JSON.parse(readText(PACKAGE_JSON_PATH)) as {name: string; version: string}

  it('documents the current contract version, control protocol version and client version', () => {
    expect(matrix).toContain(TESTBED_CONTRACT)
    expect(hasTableRow(matrix, TESTBED_CONTRACT)).toBe(true)
    expect(matrix).toContain(`v: ${PROTOCOL_VERSION}`)
    expect(matrix).toContain(packageJson.name)
    expect(matrix).toContain(`\`${packageJson.version}\``)
    expect(readme).toContain('docs/testbed-compatibility.md')
  })

  it('lists every contract method in the version matrix', () => {
    for (const method of CONTRACT_METHODS) {
      expect(hasTableRow(matrix, method), `missing method row: ${method}`).toBe(true)
    }
  })

  it('lists every capability bit in the version matrix', () => {
    for (const capability of CAPABILITY_BITS) {
      expect(hasTableRow(matrix, capability), `missing capability row: ${capability}`).toBe(true)
    }
  })

  it('lists every shared behavior scenario in the coverage table', () => {
    for (const scenario of SHARED_SCENARIOS) {
      expect(hasTableRow(matrix, scenario), `missing scenario row: ${scenario}`).toBe(true)
    }
  })

  it('records fixture sources with pinned revisions and SHA-256 hashes', () => {
    expect(matrix).toContain('src-tauri/tests/fixtures/plugin-testbed/v1/contract.json')
    expect(matrix).toContain('src-tauri/tests/fixtures/plugin-testbed/v1/scenarios.json')
    expect(matrix).toContain('src-tauri/tests/fixtures/plugin-testbed/v1/android.json')
    expect(matrix).toMatch(/\b[0-9a-f]{40}\b/)
    expect(matrix).toMatch(/\b[0-9a-f]{64}\b/)
  })
})
