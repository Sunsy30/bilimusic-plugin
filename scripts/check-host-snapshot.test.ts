import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {beforeAll, describe, expect, it} from 'vitest'
import {TOOLCHAIN_PINS} from '../packages/create-bmplugin/src/pins.js'
import {
  inspectInstalled,
  parseSnapshot,
  validateSnapshot,
  type InstalledSdk,
  type Snapshot
} from './check-host-snapshot.js'

const repoRoot = fileURLToPath(new URL('..', import.meta.url))
const snapshotText = readFileSync(join(repoRoot, 'host-sdk.json'), 'utf8')

function snapshot(): Snapshot {
  return parseSnapshot(snapshotText)
}

function copy(installed: InstalledSdk): InstalledSdk {
  return structuredClone(installed)
}

function withPendingProbe(kind: 'sdkNamespace' | 'packageText', value: string): Snapshot {
  return {
    ...snapshot(),
    notYetInSdk: [
      {
        id: 'TEST-01',
        api: 'future.registerTool',
        reason: 'not in the installed SDK',
        probes: [{kind, value}]
      }
    ]
  }
}

function report(problems: string[]): string {
  return problems.join('\n')
}

let installed: InstalledSdk

beforeAll(async () => {
  installed = await inspectInstalled(repoRoot)
}, 120_000)

describe('host SDK snapshot', () => {
  it('matches the installed SDK and the pinned versions', () => {
    expect(validateSnapshot(snapshot(), installed, TOOLCHAIN_PINS)).toEqual([])
  })

  it('asks for a separate upgrade PR when the installed version moves', () => {
    const changed = copy(installed)
    changed.version = '9.9.9'
    const problems = report(validateSnapshot(snapshot(), changed, TOOLCHAIN_PINS))
    expect(problems).toContain('separate PR')
    expect(problems).toContain('host PR/Release')
  })

  it('keeps host-sdk.json and pins.ts in sync', () => {
    const problems = report(validateSnapshot(snapshot(), installed, {...TOOLCHAIN_PINS, tools: '9.9.9'}))
    expect(problems).toContain('packages/create-bmplugin/src/pins.ts')
  })

  it('reports added and removed Sdk namespaces', () => {
    const changed = copy(installed)
    changed.namespaces = [...changed.namespaces.filter(name => name !== 'accounts'), 'newNamespace'].sort(
      (left, right) => left.localeCompare(right)
    )
    const problems = report(validateSnapshot(snapshot(), changed, TOOLCHAIN_PINS))
    expect(problems).toContain('Sdk.newNamespace is new')
    expect(problems).toContain('Sdk.accounts is in host-sdk.json but missing')
  })

  it('reports added exports', () => {
    const changed = copy(installed)
    changed.exports = [...changed.exports, {subpath: './new', types: './new.d.mts'}].sort((left, right) =>
      left.subpath.localeCompare(right.subpath)
    )
    expect(report(validateSnapshot(snapshot(), changed, TOOLCHAIN_PINS))).toContain('export "./new" is new')
  })

  it('names the changed contract constant and the added entry', () => {
    const changed = copy(installed)
    const permissions = changed.contract.PERMISSIONS as string[]
    changed.contract.PERMISSIONS = [...permissions, 'new.permission']
    const problems = report(validateSnapshot(snapshot(), changed, TOOLCHAIN_PINS))
    expect(problems).toContain('contract constant PERMISSIONS changed')
    expect(problems).toContain('added new.permission')
  })

  it('reports a contract constant that is new in the installed SDK', () => {
    const changed = copy(installed)
    changed.contract.FEATURE_FLAGS = ['experimental']
    const problems = report(validateSnapshot(snapshot(), changed, TOOLCHAIN_PINS))
    expect(problems).toContain('contract constant FEATURE_FLAGS is new')
    expect(problems).toContain('separate snapshot PR')
  })

  it('fails when a notYetInSdk namespace arrives and says how to resolve it', () => {
    const changed = copy(installed)
    changed.namespaces = [...changed.namespaces, 'future'].sort((left, right) => left.localeCompare(right))
    const problems = report(validateSnapshot(withPendingProbe('sdkNamespace', 'future'), changed, TOOLCHAIN_PINS))
    expect(problems).toContain('future.registerTool')
    expect(problems).toContain('delete this entry and raise the snapshot version')
  })

  it('fails when a notYetInSdk symbol appears in the package files', () => {
    const changed = copy(installed)
    changed.packageText += '\nexport const futuretool = () => {}'
    const problems = report(validateSnapshot(withPendingProbe('packageText', 'futureTool'), changed, TOOLCHAIN_PINS))
    expect(problems).toContain('future.registerTool')
    expect(problems).toContain('delete this entry and raise the snapshot version')
  })

  it('rejects an unsupported snapshot schema', () => {
    expect(() => parseSnapshot('{"schema": 2}')).toThrow(/schema must be 1/u)
  })
})
