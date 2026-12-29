import {createHash} from 'node:crypto'
import {readdir, readFile, stat} from 'node:fs/promises'
import {join, relative, resolve, sep} from 'node:path'
import {buildPluginArchive, readPluginArchive} from '@bilimusic/plugin-tools/core'
import type {ResolveReply} from './connection.js'
import type {LocalPluginConfig} from './config.js'
import {FRAME_LIMIT} from './contract.js'
import {TestbedError} from './errors.js'
import {compareVersions, parseRange, parseVersion, satisfiesVersion} from './semver.js'
import {dependencyEntry, isPluginId, isRecord} from './validate.js'

const MAX_FALLBACK_DEPTH = 4
const MAX_FALLBACK_CANDIDATES = 256
const MAX_SCAN_PACKAGE_BYTES = 16 * 1024 * 1024
const IGNORED_FALLBACK_DIRS = new Set(['node_modules', '.git', '.bilimusic'])

/** A validated local package ready to send over the control session. */
export interface LocalPackage {
  readonly id: string
  readonly version: string
  readonly platforms: readonly string[] | undefined
  readonly sha256: string
  readonly size: number
  readonly bytes: Uint8Array
}

/** Active install context used to answer server-initiated resolvePackage requests. */
export interface LocalResolveContext {
  readonly config: LocalPluginConfig
  readonly target: LocalPackage
  readonly targetPath: string
}

interface ParsedResolveRequest {
  id: string
  range: ReturnType<typeof parseRange> & object
  platform: string
  source: 'override' | 'fallback'
}

interface ManifestMetadata {
  id: string
  version: string
  platforms: readonly string[] | undefined
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function invalidPackage(message: string, cause?: unknown): TestbedError {
  return new TestbedError('local_package_invalid', message, cause === undefined ? {} : {cause})
}

function parsePlatforms(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every(item => typeof item === 'string')) {
    throw invalidPackage('local package manifest has invalid platforms')
  }
  return value.length === 0 ? undefined : value
}

function manifestMetadata(manifest: unknown): ManifestMetadata {
  if (!isRecord(manifest)) throw invalidPackage('local package manifest is missing')
  if (!isPluginId(manifest.id)) throw invalidPackage('local package manifest id is invalid')
  if (typeof manifest.version !== 'string' || parseVersion(manifest.version) === undefined) {
    throw invalidPackage('local package manifest version is invalid')
  }
  return {
    id: manifest.id,
    version: manifest.version,
    platforms: parsePlatforms(manifest.platforms)
  }
}

function readArchive(bytes: Uint8Array): LocalPackage {
  if (bytes.length === 0 || bytes.length > FRAME_LIMIT) {
    throw invalidPackage('local package size is outside the frame limit')
  }
  let manifest: unknown
  try {
    manifest = (readPluginArchive(bytes) as unknown as {manifest: unknown}).manifest
  } catch (error) {
    throw invalidPackage('local package is not a valid .bmplugin archive', error)
  }
  const meta = manifestMetadata(manifest)
  let sha256: string
  try {
    sha256 = sha256Hex(bytes)
  } catch (error) {
    throw invalidPackage('unable to hash local package', error)
  }
  return {
    ...meta,
    sha256,
    size: bytes.length,
    bytes
  }
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

async function statPath(path: string): Promise<Awaited<ReturnType<typeof stat>> | undefined> {
  try {
    return await stat(path)
  } catch {
    return undefined
  }
}

async function collectFiles(directory: string): Promise<Map<string, Uint8Array>> {
  const root = resolve(directory)
  const files = new Map<string, Uint8Array>()
  let totalBytes = 0
  async function walk(current: string): Promise<void> {
    const entries = await readdir(current, {withFileTypes: true})
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) {
        await walk(path)
        continue
      }
      if (!entry.isFile()) throw invalidPackage('local package contains an unsupported entry')
      const info = await stat(path)
      totalBytes += info.size
      if (totalBytes > MAX_SCAN_PACKAGE_BYTES) {
        throw invalidPackage('local package exceeds its size limit')
      }
      const name = relative(root, path).split(sep).join('/')
      files.set(name, new Uint8Array(await readFile(path)))
    }
  }
  try {
    await walk(root)
  } catch (error) {
    if (error instanceof TestbedError) throw error
    throw invalidPackage('unable to read local package directory', error)
  }
  return files
}

async function packDirectory(directory: string): Promise<LocalPackage> {
  const files = await collectFiles(directory)
  if (!files.has('manifest.json')) throw invalidPackage('local package is missing manifest.json')
  let bytes: Uint8Array
  try {
    bytes = buildPluginArchive(files)
  } catch (error) {
    throw invalidPackage('local package failed archive validation', error)
  }
  const packed = Uint8Array.from(bytes)
  const pkg = readArchive(packed)
  return {...pkg, bytes: packed}
}

interface DirectorySource {
  kind: 'package'
  directory: string
}

async function resolveDirectorySource(directory: string): Promise<DirectorySource | undefined> {
  if (await isFile(join(directory, 'manifest.json'))) {
    return {kind: 'package', directory}
  }
  for (const build of ['dist/plugin/dev/build', 'dist/plugin/production/build']) {
    const candidate = join(directory, build)
    if (await isFile(join(candidate, 'manifest.json'))) {
      return {kind: 'package', directory: candidate}
    }
  }
  return undefined
}

/** Resolves a local path into `.bmplugin` bytes or throws a documented local error. */
export async function loadLocalPackage(
  sourcePath: string,
  baseDir: string,
  label = 'local package'
): Promise<LocalPackage> {
  const absolute = resolve(baseDir, sourcePath)
  const info = await statPath(absolute)
  if (info === undefined) {
    throw new TestbedError('plugin_path_not_found', `${label} path does not exist`, {
      details: {checkedPaths: [absolute]}
    })
  }
  if (info.isFile()) {
    if (info.size > MAX_SCAN_PACKAGE_BYTES) {
      throw invalidPackage('local package exceeds its size limit')
    }
    let bytes: Uint8Array
    try {
      bytes = new Uint8Array(await readFile(absolute))
    } catch (error) {
      throw invalidPackage('unable to read local package file', error)
    }
    return readArchive(bytes)
  }
  if (info.isDirectory()) {
    const source = await resolveDirectorySource(absolute)
    if (source === undefined) {
      throw new TestbedError(
        'plugin_build_not_found',
        'no plugin build found; run vite build (or pnpm build / pnpm plugin:build) first',
        {
          details: {
            checkedPaths: [
              absolute,
              join(absolute, 'manifest.json'),
              join(absolute, 'dist/plugin/dev/build'),
              join(absolute, 'dist/plugin/production/build')
            ]
          }
        }
      )
    }
    return packDirectory(source.directory)
  }
  throw new TestbedError('plugin_path_not_found', `${label} path is not a file or directory`, {
    details: {checkedPaths: [absolute]}
  })
}

/** Returns whether a local path currently resolves to a package source. */
export async function hasLocalPackage(sourcePath: string, baseDir: string): Promise<boolean> {
  const absolute = resolve(baseDir, sourcePath)
  const info = await statPath(absolute)
  if (info === undefined) return false
  if (info.isFile()) return true
  if (info.isDirectory()) return (await resolveDirectorySource(absolute)) !== undefined
  return false
}

function platformCompatible(pkg: {platforms?: readonly string[]}, platform: string): boolean {
  return pkg.platforms === undefined || pkg.platforms.includes(platform)
}

function validateResolveParams(params: unknown): ParsedResolveRequest {
  if (!isRecord(params)) throw new TestbedError('invalid_request', 'resolvePackage params must be an object')
  const keys = Object.keys(params)
  if (
    keys.length !== 4 ||
    !keys.every(key => ['id', 'range', 'platform', 'source'].includes(key)) ||
    !isPluginId(params.id) ||
    typeof params.range !== 'string' ||
    typeof params.platform !== 'string' ||
    params.platform.length === 0 ||
    (params.source !== 'override' && params.source !== 'fallback')
  ) {
    throw new TestbedError('invalid_request', 'resolvePackage params are malformed')
  }
  const range = parseRange(params.range)
  if (range === undefined) throw new TestbedError('invalid_request', 'resolvePackage range must be semver')
  return {id: params.id, range, platform: params.platform, source: params.source}
}

function validateForRequest(pkg: LocalPackage, request: ParsedResolveRequest): void {
  if (pkg.id !== request.id) {
    throw new TestbedError('local_package_id_mismatch', 'local package id does not match the requested id', {
      details: {expectedId: request.id, actualId: pkg.id}
    })
  }
  if (!satisfiesVersion(pkg.version, request.range)) {
    throw new TestbedError('dependency_range_unsatisfied', 'local package version does not satisfy the range', {
      details: {id: pkg.id, version: pkg.version, range: request.range.raw}
    })
  }
  if (!platformCompatible(pkg, request.platform)) {
    throw new TestbedError('package_incompatible', 'local package does not support the requested platform', {
      details: {id: pkg.id, platform: request.platform}
    })
  }
}

function replyForPackage(pkg: LocalPackage): ResolveReply {
  return {
    found: true,
    header: {id: pkg.id, version: pkg.version, sha256: pkg.sha256, size: pkg.size},
    binary: pkg.bytes
  }
}

async function resolveOverride(context: LocalResolveContext, request: ParsedResolveRequest): Promise<LocalPackage> {
  if (request.id === context.target.id) {
    validateForRequest(context.target, request)
    return context.target
  }
  let dependency: ReturnType<typeof dependencyEntry> | undefined
  try {
    const value = context.config.dependencies[request.id]
    if (value !== undefined) dependency = dependencyEntry(value)
  } catch {
    dependency = undefined
  }
  if (dependency?.path === undefined) {
    throw new TestbedError('local_package_invalid', 'local override is not configured for this package')
  }
  const pkg = await loadLocalPackage(dependency.path, context.config.directory, 'local override')
  validateForRequest(pkg, request)
  return pkg
}

interface DirectoryCandidate {
  readonly kind: 'dir'
  readonly directory: string
}

interface FileCandidate {
  readonly kind: 'file'
  readonly path: string
}

type FallbackCandidate = DirectoryCandidate | FileCandidate

async function readManifestFile(directory: string): Promise<ManifestMetadata | undefined> {
  try {
    const bytes = await readFile(join(directory, 'manifest.json'))
    if (bytes.length > 1024 * 1024) return undefined
    const parsed: unknown = JSON.parse(bytes.toString('utf8'))
    return manifestMetadata(parsed)
  } catch {
    return undefined
  }
}

async function readFileMetadata(path: string): Promise<ManifestMetadata | undefined> {
  try {
    const info = await stat(path)
    if (!info.isFile() || info.size === 0 || info.size > MAX_SCAN_PACKAGE_BYTES) return undefined
    const bytes = new Uint8Array(await readFile(path))
    const manifest = (readPluginArchive(bytes) as unknown as {manifest: unknown}).manifest
    return manifestMetadata(manifest)
  } catch {
    return undefined
  }
}

interface ScanState {
  candidates: number
}

function addCandidate(out: FallbackCandidate[], state: ScanState, candidate: FallbackCandidate): void {
  state.candidates += 1
  out.push(candidate)
}

async function collectEntry(
  path: string,
  entry: {name: string; isDirectory(): boolean; isFile(): boolean},
  depth: number,
  state: ScanState,
  out: FallbackCandidate[]
): Promise<void> {
  if (entry.isDirectory()) {
    if (IGNORED_FALLBACK_DIRS.has(entry.name)) return
    if (await isFile(join(path, 'manifest.json'))) {
      addCandidate(out, state, {kind: 'dir', directory: path})
      return
    }
    await scanDirectory(path, depth + 1, state, out)
    return
  }
  if (entry.isFile() && entry.name.endsWith('.bmplugin')) {
    addCandidate(out, state, {kind: 'file', path})
  }
}

async function scanDirectory(
  directory: string,
  depth: number,
  state: ScanState,
  out: FallbackCandidate[]
): Promise<void> {
  if (depth >= MAX_FALLBACK_DEPTH || state.candidates >= MAX_FALLBACK_CANDIDATES) return
  let entries
  try {
    entries = await readdir(directory, {withFileTypes: true})
  } catch {
    return
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (state.candidates >= MAX_FALLBACK_CANDIDATES) return
    await collectEntry(join(directory, entry.name), entry, depth, state, out)
  }
}

function fallbackRoots(context: LocalResolveContext, id: string): string[] {
  const roots: string[] = []
  const dependency = context.config.dependencies[id]
  if (dependency !== undefined) {
    const entry = dependencyEntry(dependency)
    if (entry.fallbackPath !== undefined) {
      roots.push(resolve(context.config.directory, entry.fallbackPath))
    }
  }
  for (const path of context.config.fallbackPaths) {
    roots.push(resolve(context.config.directory, path))
  }
  const seen = new Set<string>()
  return roots.filter(root => {
    if (seen.has(root)) return false
    seen.add(root)
    return true
  })
}

async function candidateFor(
  candidate: FallbackCandidate,
  request: ParsedResolveRequest
): Promise<LocalPackage | undefined> {
  const meta =
    candidate.kind === 'dir' ? await readManifestFile(candidate.directory) : await readFileMetadata(candidate.path)
  if (meta === undefined || meta.id !== request.id) return undefined
  if (!satisfiesVersion(meta.version, request.range)) return undefined
  if (!platformCompatible(meta, request.platform)) return undefined
  try {
    if (candidate.kind === 'dir') return await packDirectory(candidate.directory)
    const bytes = new Uint8Array(await readFile(candidate.path))
    return readArchive(bytes)
  } catch {
    return undefined
  }
}

async function collectRoot(root: string, state: ScanState, candidates: FallbackCandidate[]): Promise<void> {
  const info = await statPath(root)
  if (info === undefined) return
  if (info.isFile()) {
    addCandidate(candidates, state, {kind: 'file', path: root})
    return
  }
  if (!info.isDirectory()) return
  if (await isFile(join(root, 'manifest.json'))) {
    addCandidate(candidates, state, {kind: 'dir', directory: root})
    return
  }
  await scanDirectory(root, 0, state, candidates)
}

function pickHighestVersion(matches: readonly LocalPackage[]): LocalPackage | undefined {
  let best: LocalPackage | undefined
  for (const pkg of matches) {
    if (best === undefined) {
      best = pkg
      continue
    }
    const current = parseVersion(pkg.version)
    const chosen = parseVersion(best.version)
    if (current !== undefined && chosen !== undefined && compareVersions(current, chosen) > 0) best = pkg
  }
  return best
}

async function selectPackage(
  candidates: readonly FallbackCandidate[],
  request: ParsedResolveRequest
): Promise<LocalPackage | undefined> {
  const matches: LocalPackage[] = []
  const versions = new Map<string, string>()
  for (const candidate of candidates) {
    const pkg = await candidateFor(candidate, request)
    if (pkg === undefined) continue
    const key = `${pkg.id}@${pkg.version}`
    const previous = versions.get(key)
    if (previous !== undefined && previous !== pkg.sha256) {
      throw new TestbedError('local_package_ambiguous', 'multiple local packages share id and version', {
        details: {id: pkg.id, version: pkg.version}
      })
    }
    versions.set(key, pkg.sha256)
    matches.push(pkg)
  }
  return pickHighestVersion(matches)
}

async function resolveFallback(
  context: LocalResolveContext,
  request: ParsedResolveRequest
): Promise<LocalPackage | undefined> {
  const state: ScanState = {candidates: 0}
  const candidates: FallbackCandidate[] = []
  for (const root of fallbackRoots(context, request.id)) {
    await collectRoot(root, state, candidates)
  }
  return selectPackage(candidates, request)
}

/** Answers server-initiated resolvePackage requests from the active install context. */
export class LocalPackageResolver {
  private context: LocalResolveContext | undefined

  setContext(context: LocalResolveContext): void {
    this.context = context
  }

  clearContext(): void {
    this.context = undefined
  }

  async handle(params: unknown): Promise<ResolveReply> {
    const context = this.context
    if (context === undefined) {
      throw new TestbedError('local_package_invalid', 'no local package context is active')
    }
    const request = validateResolveParams(params)
    if (request.source === 'override') {
      return replyForPackage(await resolveOverride(context, request))
    }
    const pkg = await resolveFallback(context, request)
    return pkg === undefined ? {found: false} : replyForPackage(pkg)
  }
}

/** Resolves the build target package used as the root of an install request. */
export async function loadTargetPackage(targetPath: string, baseDir: string): Promise<LocalPackage> {
  return loadLocalPackage(targetPath, baseDir, 'target package')
}
