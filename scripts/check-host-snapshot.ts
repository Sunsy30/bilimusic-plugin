#!/usr/bin/env node
// Checks the installed host SDK surface against host-sdk.json.
// The snapshot is read-only: upgrading it is a manual change in a separate PR.
import {readFileSync, readdirSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join, resolve} from 'node:path'
import {fileURLToPath, pathToFileURL} from 'node:url'
import process from 'node:process'
import ts from 'typescript'

export interface SnapshotEntry<T> {
  value: T
  source: string
}

export interface SnapshotPackage {
  name: string
  version: string
  source: string
}

export interface SnapshotExport {
  subpath: string
  types: string
  source: string
}

export interface SnapshotNamespace {
  name: string
  source: string
}

export interface SnapshotProbe {
  kind: string
  value: string
}

export interface SnapshotNotYetInSdk {
  id: string
  api: string
  reason: string
  probes: SnapshotProbe[]
}

export interface Snapshot {
  schema: number
  packages: {sdk: SnapshotPackage; tools: SnapshotPackage}
  exports: SnapshotExport[]
  sdkNamespaces: SnapshotNamespace[]
  contract: Record<string, SnapshotEntry<unknown>>
  notYetInSdk: SnapshotNotYetInSdk[]
}

export interface InstalledContract {
  HOST_API_VERSION: number
  FILE_CHUNK_BYTES: number
  PACKAGE_FORMAT: string
  DESKTOP_PLATFORMS: string[]
  PLUGIN_PLATFORMS: string[]
  PLUGIN_VIEW_TARGETS: Record<string, string>
  HOST_CONTRACTS: string[]
  ERROR_CODES: string[]
  EVENTS: string[]
  METHODS: string[]
  PERMISSIONS: string[]
}

export interface InstalledSdk {
  version: string
  toolsVersion: string
  exports: {subpath: string; types: string}[]
  namespaces: string[]
  contract: InstalledContract
  packageText: string
}

export interface Pins {
  sdk: string
  tools: string
}

interface InstalledPackage {
  name: string
  version: string
  exports?: Record<string, {types?: string}>
}

interface ContractModule {
  HOST_API_VERSION: number
  FILE_CHUNK_BYTES: number
  PACKAGE_FORMAT: string
  DESKTOP_PLATFORMS: readonly string[]
  PLUGIN_PLATFORMS: readonly string[]
  PLUGIN_VIEW_TARGETS: Record<string, string>
  HOST_CONTRACTS: Record<string, unknown>
  ERROR_CODES: readonly string[]
  EVENTS: Record<string, unknown>
  METHODS: Record<string, unknown>
  PERMISSIONS: readonly string[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseSnapshot(text: string): Snapshot {
  const value: unknown = JSON.parse(text)
  if (!isRecord(value)) throw new Error('host-sdk.json must contain a JSON object')
  if (value.schema !== 1) {
    throw new Error(`host-sdk.json schema must be 1, found ${String(value.schema)}; regenerate it by hand`)
  }
  for (const key of ['packages', 'exports', 'sdkNamespaces', 'contract', 'notYetInSdk']) {
    if (value[key] === undefined) throw new Error(`host-sdk.json is missing "${key}"`)
  }
  return value as unknown as Snapshot
}

function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, 'utf8')) as T
}

export function readSdkNamespaces(typesEntry: string): string[] {
  const program = ts.createProgram({
    rootNames: [typesEntry],
    options: {
      module: ts.ModuleKind.NodeNext,
      moduleResolution: ts.ModuleResolutionKind.NodeNext,
      target: ts.ScriptTarget.ES2022,
      skipLibCheck: true,
      noEmit: true
    }
  })
  const checker = program.getTypeChecker()
  const source = program.getSourceFile(typesEntry)
  const moduleSymbol = source === undefined ? undefined : checker.getSymbolAtLocation(source)
  const sdk =
    moduleSymbol === undefined
      ? undefined
      : checker.getExportsOfModule(moduleSymbol).find(symbol => symbol.name === 'Sdk')
  if (sdk === undefined) throw new Error(`cannot find the exported Sdk interface in ${typesEntry}`)
  return checker
    .getPropertiesOfType(checker.getDeclaredTypeOfSymbol(sdk))
    .map(property => property.name)
    .sort((left, right) => left.localeCompare(right))
}

function collectPackageText(directory: string): string {
  const parts: string[] = []
  for (const entry of readdirSync(directory, {withFileTypes: true})) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) parts.push(collectPackageText(path))
    else if (entry.name.endsWith('.mjs') || entry.name.endsWith('.d.mts')) parts.push(readFileSync(path, 'utf8'))
  }
  return parts.join('\n').toLowerCase()
}

export async function inspectInstalled(root: string): Promise<InstalledSdk> {
  const require = createRequire(join(root, 'packages/vite-bmplugin/package.json'))
  const sdkDirectory = dirname(require.resolve('@bilimusic/plugin-sdk'))
  const toolsDirectory = dirname(require.resolve('@bilimusic/plugin-tools'))
  const sdkPackage = readJson<InstalledPackage>(join(sdkDirectory, 'package.json'))
  const toolsPackage = readJson<InstalledPackage>(join(toolsDirectory, 'package.json'))
  const rootExport = sdkPackage.exports?.['.']
  if (rootExport?.types === undefined) throw new Error('@bilimusic/plugin-sdk exports["."].types is missing')
  const contract = (await import(pathToFileURL(join(sdkDirectory, 'contract.mjs')).href)) as ContractModule
  return {
    version: sdkPackage.version,
    toolsVersion: toolsPackage.version,
    exports: Object.entries(sdkPackage.exports ?? {})
      .map(([subpath, target]) => ({subpath, types: target.types ?? ''}))
      .sort((left, right) => left.subpath.localeCompare(right.subpath)),
    namespaces: readSdkNamespaces(resolve(sdkDirectory, rootExport.types)),
    contract: {
      HOST_API_VERSION: contract.HOST_API_VERSION,
      FILE_CHUNK_BYTES: contract.FILE_CHUNK_BYTES,
      PACKAGE_FORMAT: contract.PACKAGE_FORMAT,
      DESKTOP_PLATFORMS: [...contract.DESKTOP_PLATFORMS],
      PLUGIN_PLATFORMS: [...contract.PLUGIN_PLATFORMS],
      PLUGIN_VIEW_TARGETS: {...contract.PLUGIN_VIEW_TARGETS},
      HOST_CONTRACTS: Object.keys(contract.HOST_CONTRACTS),
      ERROR_CODES: [...contract.ERROR_CODES],
      EVENTS: Object.keys(contract.EVENTS),
      METHODS: Object.keys(contract.METHODS),
      PERMISSIONS: [...contract.PERMISSIONS]
    },
    packageText: collectPackageText(sdkDirectory)
  }
}

export async function readPins(root: string): Promise<Pins> {
  const url = pathToFileURL(join(root, 'packages/create-bmplugin/src/pins.ts')).href
  const module = (await import(url)) as {TOOLCHAIN_PINS: Pins}
  return {sdk: module.TOOLCHAIN_PINS.sdk, tools: module.TOOLCHAIN_PINS.tools}
}

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(item => stableJson(item)).join(',') + ']'
  if (isRecord(value)) {
    const entries = Object.keys(value)
      .sort((left, right) => left.localeCompare(right))
      .map(key => JSON.stringify(key) + ':' + stableJson(value[key]))
    return '{' + entries.join(',') + '}'
  }
  return JSON.stringify(value) ?? 'undefined'
}

function summarizeEntries(added: string[], removed: string[]): string {
  const parts: string[] = []
  if (added.length > 0) parts.push('added ' + added.join(', '))
  if (removed.length > 0) parts.push('removed ' + removed.join(', '))
  return parts.join('; ')
}

function describeArrayDifference(expected: unknown[], actual: unknown[]): string {
  const expectedItems = expected.map(item => String(item))
  const actualItems = actual.map(item => String(item))
  const added = actualItems.filter(item => !expectedItems.includes(item))
  const removed = expectedItems.filter(item => !actualItems.includes(item))
  return added.length === 0 && removed.length === 0 ? 'the entries were reordered' : summarizeEntries(added, removed)
}

function describeRecordDifference(expected: Record<string, unknown>, actual: Record<string, unknown>): string {
  const expectedKeys = Object.keys(expected)
  const actualKeys = Object.keys(actual)
  const added = actualKeys.filter(key => !expectedKeys.includes(key))
  const removed = expectedKeys.filter(key => !actualKeys.includes(key))
  if (added.length > 0 || removed.length > 0) return summarizeEntries(added, removed)
  const changed = actualKeys.filter(key => stableJson(expected[key]) !== stableJson(actual[key]))
  return 'changed values for ' + changed.join(', ')
}

function describeDifference(snapshotValue: unknown, installedValue: unknown): string {
  if (Array.isArray(snapshotValue) && Array.isArray(installedValue)) {
    return describeArrayDifference(snapshotValue, installedValue)
  }
  if (isRecord(snapshotValue) && isRecord(installedValue)) {
    return describeRecordDifference(snapshotValue, installedValue)
  }
  return `host-sdk.json has ${stableJson(snapshotValue)}, installed has ${stableJson(installedValue)}`
}

function validateVersions(snapshot: Snapshot, installed: InstalledSdk, pins: Pins): string[] {
  const problems: string[] = []
  const entries = [
    {label: 'sdk', snapshot: snapshot.packages.sdk, installed: installed.version, pins: pins.sdk},
    {label: 'tools', snapshot: snapshot.packages.tools, installed: installed.toolsVersion, pins: pins.tools}
  ]
  for (const entry of entries) {
    if (entry.snapshot.version !== entry.pins) {
      problems.push(
        `host-sdk.json records ${entry.snapshot.name}@${entry.snapshot.version} but packages/create-bmplugin/src/pins.ts pins ${entry.pins}; update both in a separate snapshot PR that links the host PR/Release`
      )
    }
    if (entry.snapshot.version !== entry.installed) {
      problems.push(
        `${entry.snapshot.name} changed from ${entry.snapshot.version} (host-sdk.json) to ${entry.installed} (installed); upgrade the snapshot in a separate PR that links the host PR/Release`
      )
    }
  }
  return problems
}

function validateExports(snapshot: Snapshot, installed: InstalledSdk): string[] {
  const problems: string[] = []
  const expected = new Map(snapshot.exports.map(entry => [entry.subpath, entry.types]))
  const actual = new Map(installed.exports.map(entry => [entry.subpath, entry.types]))
  for (const [subpath, types] of expected) {
    const installedTypes = actual.get(subpath)
    if (installedTypes === undefined) {
      problems.push(
        `export "${subpath}" is in host-sdk.json but missing from the installed SDK; remove it in a separate snapshot PR that links the host PR/Release`
      )
    } else if (installedTypes !== types) {
      problems.push(
        `export "${subpath}" types changed from ${types} to ${installedTypes}; update host-sdk.json in a separate snapshot PR that links the host PR/Release`
      )
    }
  }
  for (const subpath of actual.keys()) {
    if (!expected.has(subpath)) {
      problems.push(
        `export "${subpath}" is new in the installed SDK; add it in a separate snapshot PR that links the host PR/Release`
      )
    }
  }
  return problems
}

function validateNamespaces(snapshot: Snapshot, installed: InstalledSdk): string[] {
  const problems: string[] = []
  const expected = new Set(snapshot.sdkNamespaces.map(entry => entry.name))
  const actual = new Set(installed.namespaces)
  for (const name of expected) {
    if (!actual.has(name)) {
      problems.push(
        `Sdk.${name} is in host-sdk.json but missing from the installed SDK; remove it in a separate snapshot PR that links the host PR/Release`
      )
    }
  }
  for (const name of actual) {
    if (!expected.has(name)) {
      problems.push(
        `Sdk.${name} is new in the installed SDK; add it in a separate snapshot PR that links the host PR/Release`
      )
    }
  }
  return problems
}

function validateContract(snapshot: Snapshot, installed: InstalledSdk): string[] {
  const problems: string[] = []
  const installedContract = installed.contract as unknown as Record<string, unknown>
  for (const [key, entry] of Object.entries(snapshot.contract)) {
    const installedValue = installedContract[key]
    if (installedValue === undefined) {
      problems.push(
        `contract constant ${key} is in host-sdk.json but missing from the installed SDK; remove it in a separate snapshot PR that links the host PR/Release`
      )
    } else if (stableJson(entry.value) !== stableJson(installedValue)) {
      problems.push(
        `contract constant ${key} changed in @bilimusic/plugin-sdk@${installed.version}: ${describeDifference(entry.value, installedValue)}; update host-sdk.json in a separate snapshot PR that links the host PR/Release`
      )
    }
  }
  return problems
}

function validateNotYetInSdk(snapshot: Snapshot, installed: InstalledSdk): string[] {
  const problems: string[] = []
  for (const entry of snapshot.notYetInSdk) {
    const hits: string[] = []
    for (const probe of entry.probes) {
      if (probe.kind === 'sdkNamespace' && installed.namespaces.includes(probe.value)) hits.push(`Sdk.${probe.value}`)
      else if (probe.kind === 'packageText' && installed.packageText.includes(probe.value.toLowerCase()))
        hits.push(`"${probe.value}" in the package files`)
      else if (probe.kind !== 'sdkNamespace' && probe.kind !== 'packageText') {
        problems.push(`notYetInSdk entry ${entry.id} has unknown probe kind "${probe.kind}"; fix host-sdk.json`)
      }
    }
    if (hits.length > 0) {
      problems.push(
        `notYetInSdk entry "${entry.api}" (${entry.id}) now matches ${hits.join(', ')}: the symbol has entered the SDK; delete this entry and raise the snapshot version in a separate PR that links the host PR/Release`
      )
    }
  }
  return problems
}

export function validateSnapshot(snapshot: Snapshot, installed: InstalledSdk, pins: Pins): string[] {
  return [
    ...validateVersions(snapshot, installed, pins),
    ...validateExports(snapshot, installed),
    ...validateNamespaces(snapshot, installed),
    ...validateContract(snapshot, installed),
    ...validateNotYetInSdk(snapshot, installed)
  ]
}

async function main(): Promise<void> {
  const root = process.cwd()
  try {
    const snapshot = parseSnapshot(readFileSync(join(root, 'host-sdk.json'), 'utf8'))
    const installed = await inspectInstalled(root)
    const pins = await readPins(root)
    const problems = validateSnapshot(snapshot, installed, pins)
    if (problems.length === 0) {
      console.log(`✓ host SDK snapshot (${snapshot.packages.sdk.name}@${installed.version})`)
      return
    }
    console.error('✗ host SDK snapshot')
    for (const problem of problems) console.error(`  - ${problem}`)
    process.exitCode = 1
  } catch (error) {
    console.error(`✗ host SDK snapshot: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  void main()
}
