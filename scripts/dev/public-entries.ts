import {existsSync, readFileSync, readdirSync} from 'node:fs'
import {join} from 'node:path'

/** One published entry point and the source file that defines it. */
export interface PublicEntry {
  /** Package directory relative to the repository root, e.g. `packages/vite-bmplugin`. */
  packageDir: string
  /** Export subpath from `package.json`, e.g. `.` or `./view`. */
  exportPath: string
  /** Source file relative to the repository root, using forward slashes. */
  source: string
}

/** A published export whose declaration source could not be found. */
export interface UnresolvedPublicExport {
  /** Package directory relative to the repository root. */
  packageDir: string
  /** Export subpath from `package.json`. */
  exportPath: string
  /** Types or runtime target that did not map to a source file. */
  target: string
}

const sourceExtensions = ['.d.ts', '.d.mts', '.ts', '.mts', '.js', '.mjs'] as const
// Generated protocol bindings are checked by their generator tests, not the
// public API documentation gate.
const generatedTarget = /(?:^|\/)gen(?:\/|$)/u

function typeTarget(value: unknown): string | undefined {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) {
    for (const item of value) {
      const target = typeTarget(item)
      if (target !== undefined) return target
    }
    return undefined
  }
  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>
    for (const key of ['types', 'default', 'import', 'require'] as const) {
      const target = typeTarget(record[key])
      if (target !== undefined) return target
    }
  }
  return undefined
}

function stripExtension(path: string): string {
  for (const extension of sourceExtensions) {
    if (path.endsWith(extension)) return path.slice(0, -extension.length)
  }
  return path
}

function resolveSource(root: string, packageDir: string, target: string): string | undefined {
  const normalized = target.replace(/^\.\//u, '')
  const stripped = stripExtension(normalized).replace(/^dist\//u, '')
  const candidates = new Set<string>()
  for (const extension of ['.ts', '.mts']) {
    candidates.add(`src/${stripped}${extension}`)
    candidates.add(`${stripped}${extension}`)
  }
  // Hand-written declarations such as `client.d.ts` have no source module.
  candidates.add(normalized)
  for (const candidate of candidates) {
    if (!existsSync(join(root, packageDir, candidate))) continue
    return join(packageDir, candidate).replaceAll('\\', '/')
  }
  return undefined
}

interface Scan {
  entries: PublicEntry[]
  unresolved: UnresolvedPublicExport[]
}

function scanPackage(root: string, packageDir: string, scan: Scan): void {
  const manifestPath = join(root, packageDir, 'package.json')
  if (!existsSync(manifestPath)) return
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {exports?: unknown; private?: boolean}
  if (manifest.private === true || typeof manifest.exports !== 'object' || manifest.exports === null) return
  for (const [exportPath, value] of Object.entries(manifest.exports)) {
    const target = typeTarget(value)
    if (target === undefined || generatedTarget.test(target)) continue
    const source = resolveSource(root, packageDir, target)
    if (source === undefined) scan.unresolved.push({packageDir, exportPath, target})
    else scan.entries.push({packageDir, exportPath, source})
  }
}

function scan(root: string): Scan {
  const result: Scan = {entries: [], unresolved: []}
  const packagesDir = join(root, 'packages')
  if (!existsSync(packagesDir)) return result
  for (const directory of readdirSync(packagesDir, {withFileTypes: true})) {
    if (directory.isDirectory()) scanPackage(root, `packages/${directory.name}`, result)
  }
  return result
}

/** Source files behind every published `package.json` export, sorted. */
export function publicEntryFiles(root: string): string[] {
  return [...new Set(scan(root).entries.map(entry => entry.source))].sort((left, right) => left.localeCompare(right))
}

/** Published exports that do not resolve to a source file (excluding generated code). */
export function unresolvedPublicExports(root: string): UnresolvedPublicExport[] {
  return scan(root).unresolved
}
