import {resolveLocalConfig} from './config.js'
import type {LocalPluginConfig} from './config.js'
import {TestbedError} from './errors.js'
import {hasLocalPackage} from './local-packages.js'
import type {LocalPackage, LocalResolveContext} from './local-packages.js'
import {parseRange} from './semver.js'
import type {
  ActivationResult,
  DependencyValue,
  Grant,
  InstallOptions,
  InstallPlan,
  InstallPlanItem,
  InstallPreview,
  InstallResult,
  InstalledPluginState,
  PatchInstallOptions,
  ReloadResult,
  TestbedState,
  UninstallResult
} from './types.js'
import {assertPluginId, dependencyEntry, isPluginId, isRecord, normalizeDependencyMap} from './validate.js'

function protocolError(message: string): TestbedError {
  return new TestbedError('protocol_error', message)
}

function invalidArgument(message: string): TestbedError {
  return new TestbedError('invalid_argument', message)
}

function sortStrings(values: Iterable<string>): string[] {
  return [...values].sort((left, right) => left.localeCompare(right))
}

function sortedKeys(record: Readonly<Record<string, unknown>>): string[] {
  return sortStrings(Object.keys(record))
}

function validateOptionKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) throw invalidArgument(`${label} has an unknown field: ${key}`)
  }
}

function validateDependencyRanges(dependencies: Readonly<Record<string, DependencyValue>>): void {
  for (const [id, value] of Object.entries(dependencies)) {
    const entry = dependencyEntry(value)
    if (parseRange(entry.range) === undefined) {
      throw invalidArgument(`dependency ${id} range must be a semver range`)
    }
  }
}

function parseIdList(value: unknown, label: string): string[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw invalidArgument(`${label} must be an array of plugin ids`)
  const ids = new Set<string>()
  for (const item of value) ids.add(assertPluginId(item, label))
  return sortStrings(ids)
}

function normalizeGrant(value: unknown, label: string): Grant {
  if (!isRecord(value)) throw invalidArgument(`${label} must be a grant object`)
  validateOptionKeys(value, ['name', 'scope'], label)
  if (typeof value.name !== 'string' || value.name.length === 0) {
    throw invalidArgument(`${label}.name must be a non-empty string`)
  }
  if (value.scope !== undefined) {
    try {
      JSON.stringify(value.scope)
    } catch {
      throw invalidArgument(`${label}.scope must be JSON-serializable`)
    }
    return {name: value.name, scope: value.scope}
  }
  return {name: value.name}
}

/** Wire representation of the normalized grant option. */
export interface NormalizedGrants {
  readonly wire: 'declared' | Record<string, Grant[]>
}

/** Normalizes the grant option to the wire representation. */
export function normalizeGrantsOption(value: unknown): NormalizedGrants {
  if (value === undefined || value === 'declared') return {wire: 'declared'}
  if (value === 'none') return {wire: {}}
  if (!isRecord(value)) {
    throw invalidArgument('grants must be "declared", "none" or a map of plugin grants')
  }
  const result: Record<string, Grant[]> = {}
  for (const id of sortedKeys(value)) {
    assertPluginId(id, 'grants key')
    const grants = value[id]
    if (!Array.isArray(grants)) throw invalidArgument(`grants.${id} must be an array`)
    result[id] = grants.map((grant, index) => normalizeGrant(grant, `grants.${id}[${String(index)}]`))
  }
  return {wire: result}
}

async function collectSkippedOptional(
  dependencies: Readonly<Record<string, DependencyValue>>,
  directory: string,
  omitted: ReadonlySet<string>
): Promise<Set<string>> {
  const skipped = new Set<string>()
  for (const [id, value] of Object.entries(dependencies)) {
    if (omitted.has(id)) continue
    const entry = dependencyEntry(value)
    if (entry.optional === true && entry.path !== undefined) {
      if (!(await hasLocalPackage(entry.path, directory))) skipped.add(id)
    }
  }
  return skipped
}

function pathPinnedIds(
  dependencies: Readonly<Record<string, DependencyValue>>,
  excluded: ReadonlySet<string>
): string[] {
  const ids = new Set<string>()
  for (const [id, value] of Object.entries(dependencies)) {
    if (excluded.has(id)) continue
    if (dependencyEntry(value).path !== undefined) ids.add(id)
  }
  return sortStrings(ids)
}

function pinnedIds(
  targetId: string,
  dependencies: Readonly<Record<string, DependencyValue>>,
  excluded: ReadonlySet<string>
): string[] {
  // Contract: localOverrides lists every plugin id whose bytes are served through the
  // resolvePackage override source. The target plugin must be listed here and is
  // resolved with `*`; its id stays out of the wire dependencies map.
  const ids = new Set<string>([targetId, ...pathPinnedIds(dependencies, excluded)])
  return sortStrings(ids)
}

/** Prepared install request and the local resolution context active during it. */
export interface PreparedInstall {
  readonly params: Record<string, unknown>
  readonly context: LocalResolveContext
  readonly config: LocalPluginConfig
}

/** Prepares an install request from the target package and resolved config. */
export async function prepareInstall(options: {
  targetPath: string
  target: LocalPackage
  install: InstallOptions | undefined
}): Promise<PreparedInstall> {
  const raw: Record<string, unknown> =
    options.install === undefined ? {} : (options.install as unknown as Record<string, unknown>)
  if (!isRecord(raw)) throw invalidArgument('install options must be an object')
  validateOptionKeys(raw, ['dependencies', 'fallbackPaths', 'omit', 'grants', 'preview'], 'install options')
  if (raw.preview !== undefined && typeof raw.preview !== 'boolean') {
    throw invalidArgument('install preview must be a boolean')
  }
  const explicitOmit = parseIdList(raw.omit, 'install omit')
  if (explicitOmit.includes(options.target.id)) {
    throw invalidArgument('install omit must not include the target plugin')
  }
  const grants = normalizeGrantsOption(raw.grants)
  const config = await resolveLocalConfig({
    ...(raw.dependencies === undefined
      ? {}
      : {dependencies: raw.dependencies as InstallOptions['dependencies'] & object}),
    ...(raw.fallbackPaths === undefined ? {} : {fallbackPaths: raw.fallbackPaths as readonly string[]}),
    startDir: options.targetPath,
    required: raw.dependencies === undefined
  })
  validateDependencyRanges(config.dependencies)
  if (Object.hasOwn(config.dependencies, options.target.id)) {
    throw new TestbedError('target_in_dependencies', 'target plugin must not appear in dependencies', {
      details: {id: options.target.id}
    })
  }
  const omitted = new Set(explicitOmit)
  const skipped = await collectSkippedOptional(config.dependencies, config.directory, omitted)
  for (const id of skipped) omitted.add(id)
  const wireDependencies: Record<string, string> = {}
  for (const id of sortedKeys(config.dependencies)) {
    if (omitted.has(id)) continue
    const value = config.dependencies[id]
    if (value === undefined) continue
    wireDependencies[id] = dependencyEntry(value).range
  }
  const localOverrides = pinnedIds(options.target.id, config.dependencies, omitted)
  const params: Record<string, unknown> = {
    dependencies: wireDependencies,
    target: options.target.id,
    omit: sortStrings(omitted),
    localOverrides,
    grants: grants.wire,
    preview: raw.preview === true
  }
  return {
    params,
    context: {config, target: options.target, targetPath: options.targetPath},
    config
  }
}

/** Prepared patchInstall request and its resolution context. */
export interface PreparedPatch {
  readonly params: Record<string, unknown>
  readonly context: LocalResolveContext
  readonly config: LocalPluginConfig
}

async function resolveBaseConfig(targetPath: string, base: LocalPluginConfig | undefined): Promise<LocalPluginConfig> {
  if (base !== undefined) return base
  return resolveLocalConfig({startDir: targetPath, required: false})
}

interface PatchOverrideResult {
  readonly effective: Record<string, DependencyValue>
  readonly overrideWire: Record<string, string>
}

async function applyPatchOverrides(
  base: LocalPluginConfig,
  override: Readonly<Record<string, DependencyValue>>,
  removed: ReadonlySet<string>
): Promise<PatchOverrideResult> {
  const effective: Record<string, DependencyValue> = {...base.dependencies}
  const overrideWire: Record<string, string> = {}
  for (const id of sortedKeys(override)) {
    if (removed.has(id)) continue
    const value = override[id]
    if (value === undefined) continue
    const entry = dependencyEntry(value)
    if (entry.optional === true && entry.path !== undefined) {
      if (!(await hasLocalPackage(entry.path, base.directory))) continue
    }
    effective[id] = value
    overrideWire[id] = entry.range
  }
  for (const id of removed) delete effective[id]
  return {effective, overrideWire}
}

/** Prepares a patchInstall request by merging overrides/removals over the current config. */
export async function preparePatchInstall(options: {
  targetPath: string
  target: LocalPackage
  patch: PatchInstallOptions | undefined
  baseConfig: LocalPluginConfig | undefined
}): Promise<PreparedPatch> {
  const raw: Record<string, unknown> =
    options.patch === undefined ? {} : (options.patch as unknown as Record<string, unknown>)
  if (!isRecord(raw)) throw invalidArgument('patchInstall options must be an object')
  validateOptionKeys(raw, ['override', 'remove', 'grants'], 'patchInstall options')
  const grants = normalizeGrantsOption(raw.grants)
  const override = raw.override === undefined ? {} : normalizeDependencyMap(raw.override, 'patchInstall override')
  validateDependencyRanges(override)
  const removeIds = parseIdList(raw.remove, 'patchInstall remove')
  if (removeIds.includes(options.target.id)) {
    throw invalidArgument('patchInstall remove must not include the target plugin')
  }
  const base = await resolveBaseConfig(options.targetPath, options.baseConfig)
  validateDependencyRanges(base.dependencies)
  if (Object.hasOwn(base.dependencies, options.target.id) || Object.hasOwn(override, options.target.id)) {
    throw new TestbedError('target_in_dependencies', 'target plugin must not appear in dependencies', {
      details: {id: options.target.id}
    })
  }
  const removed = new Set(removeIds)
  const {effective, overrideWire} = await applyPatchOverrides(base, override, removed)
  const config: LocalPluginConfig = {
    directory: base.directory,
    ...(base.file === undefined ? {} : {file: base.file}),
    dependencies: effective,
    fallbackPaths: base.fallbackPaths
  }
  const skipped = await collectSkippedOptional(effective, base.directory, new Set())
  // Contract wire shape for patchInstall: `override` carries semver ranges only,
  // `remove` carries sorted ids (removal takes precedence, so removed ids are never
  // written to override), `localOverrides` lists only non-target path-pinned direct
  // dependencies, and `grants` carries the grant option. There is no target or
  // preview field. Optional entries with a missing local path are skipped without
  // writing override/remove or deleting the currently installed dependency.
  const localOverrides = pathPinnedIds(effective, skipped)
  const params: Record<string, unknown> = {
    override: overrideWire,
    remove: sortStrings(removed),
    localOverrides,
    grants: grants.wire
  }
  return {
    params,
    context: {
      config: {...config, dependencies: stripSkipped(effective, skipped)},
      target: options.target,
      targetPath: options.targetPath
    },
    config
  }
}

function stripSkipped(
  dependencies: Readonly<Record<string, DependencyValue>>,
  skipped: ReadonlySet<string>
): Record<string, DependencyValue> {
  const result: Record<string, DependencyValue> = {}
  for (const [id, value] of Object.entries(dependencies)) {
    if (!skipped.has(id)) result[id] = value
  }
  return result
}

function parseGrant(value: unknown, label: string): Grant {
  if (!isRecord(value)) throw protocolError(`${label} must be a grant object`)
  if (typeof value.name !== 'string' || value.name.length === 0) {
    throw protocolError(`${label}.name is invalid`)
  }
  for (const key of Object.keys(value)) {
    if (key !== 'name' && key !== 'scope') throw protocolError(`${label} has an unexpected field`)
  }
  return value.scope === undefined ? {name: value.name} : {name: value.name, scope: value.scope}
}

function parseGrants(value: unknown, label: string): Grant[] {
  if (!Array.isArray(value)) throw protocolError(`${label} must be an array`)
  return value.map((item, index) => parseGrant(item, `${label}[${String(index)}]`))
}

function parseInstalledPlugin(value: unknown, label: string): InstalledPluginState {
  if (!isRecord(value)) throw protocolError(`${label} must be an object`)
  if (typeof value.id !== 'string' || value.id.length === 0) throw protocolError(`${label}.id is invalid`)
  if (typeof value.version !== 'string' || value.version.length === 0) {
    throw protocolError(`${label}.version is invalid`)
  }
  for (const field of ['enabled', 'trusted', 'compatible', 'revoked'] as const) {
    if (typeof value[field] !== 'boolean') throw protocolError(`${label}.${field} is invalid`)
  }
  if (!Array.isArray(value.permissions)) throw protocolError(`${label}.permissions is invalid`)
  return {
    id: value.id,
    version: value.version,
    enabled: value.enabled as boolean,
    trusted: value.trusted as boolean,
    compatible: value.compatible as boolean,
    revoked: value.revoked as boolean,
    grants: parseGrants(value.grants, `${label}.grants`),
    permissions: value.permissions
  }
}

/** Validates a testbed state summary response. */
export function parseTestbedState(value: unknown): TestbedState {
  if (!isRecord(value)) throw protocolError('testbed state must be an object')
  let catalog: TestbedState['catalog'] = null
  if (value.catalog !== null && value.catalog !== undefined) {
    if (!isRecord(value.catalog)) throw protocolError('testbed catalog state is invalid')
    if (
      typeof value.catalog.revision !== 'number' ||
      !Number.isSafeInteger(value.catalog.revision) ||
      value.catalog.revision < 0 ||
      typeof value.catalog.expiresAt !== 'number' ||
      !Number.isSafeInteger(value.catalog.expiresAt) ||
      value.catalog.expiresAt < 0 ||
      typeof value.catalog.expired !== 'boolean'
    ) {
      throw protocolError('testbed catalog state is invalid')
    }
    catalog = {
      revision: value.catalog.revision,
      expiresAt: value.catalog.expiresAt,
      expired: value.catalog.expired
    }
  }
  if (!Array.isArray(value.installed)) throw protocolError('testbed state installed is invalid')
  if (!Array.isArray(value.active)) throw protocolError('testbed state active is invalid')
  if (!Object.hasOwn(value, 'mcp')) throw protocolError('testbed state mcp is missing')
  const active: string[] = []
  for (const id of value.active) {
    if (typeof id !== 'string' || id.length === 0) throw protocolError('testbed state active id is invalid')
    active.push(id)
  }
  return {
    catalog,
    installed: value.installed.map((item, index) => parseInstalledPlugin(item, `installed[${String(index)}]`)),
    active,
    mcp: value.mcp
  }
}

function parsePlanItem(value: unknown, label: string): InstallPlanItem {
  if (!isRecord(value)) throw protocolError(`${label} must be an object`)
  if (typeof value.id !== 'string' || value.id.length === 0) throw protocolError(`${label}.id is invalid`)
  if (typeof value.name !== 'string') throw protocolError(`${label}.name is invalid`)
  if (typeof value.version !== 'string' || value.version.length === 0) {
    throw protocolError(`${label}.version is invalid`)
  }
  if (typeof value.digest !== 'string' || value.digest.length === 0) {
    throw protocolError(`${label}.digest is invalid`)
  }
  if (typeof value.required !== 'boolean' || typeof value.alreadyActive !== 'boolean') {
    throw protocolError(`${label} flags are invalid`)
  }
  if (!Array.isArray(value.permissions)) throw protocolError(`${label}.permissions is invalid`)
  return {
    id: value.id,
    name: value.name,
    author: value.author ?? null,
    version: value.version,
    digest: value.digest,
    required: value.required,
    alreadyActive: value.alreadyActive,
    permissions: value.permissions
  }
}

/** Validates an install plan response. */
export function parseInstallPlan(value: unknown): InstallPlan {
  if (!isRecord(value)) throw protocolError('install plan must be an object')
  if (
    typeof value.id !== 'string' ||
    typeof value.snapshotDigest !== 'string' ||
    typeof value.installRevision !== 'string'
  ) {
    throw protocolError('install plan header is invalid')
  }
  if (!Array.isArray(value.packages)) throw protocolError('install plan packages is invalid')
  if (!Array.isArray(value.optionalIds) || !value.optionalIds.every(item => typeof item === 'string')) {
    throw protocolError('install plan optionalIds is invalid')
  }
  if (!isRecord(value.skipped)) throw protocolError('install plan skipped is invalid')
  const skipped: Record<string, string> = {}
  for (const [id, reason] of Object.entries(value.skipped)) {
    if (typeof reason !== 'string') throw protocolError('install plan skipped reason is invalid')
    skipped[id] = reason
  }
  return {
    id: value.id,
    snapshotDigest: value.snapshotDigest,
    installRevision: value.installRevision,
    packages: value.packages.map((item, index) => parsePlanItem(item, `plan.packages[${String(index)}]`)),
    optionalIds: value.optionalIds,
    skipped
  }
}

/** Validates a preview-only install response. */
export function parseInstallPreview(value: unknown): InstallPreview {
  if (!isRecord(value) || !Object.hasOwn(value, 'plan')) {
    throw protocolError('install preview response is missing plan')
  }
  return {plan: parseInstallPlan(value.plan)}
}

/** Validates an applied install/patchInstall response. */
export function parseInstallResult(value: unknown): InstallResult {
  if (!isRecord(value)) throw protocolError('install result must be an object')
  if (!Object.hasOwn(value, 'plan') || !Object.hasOwn(value, 'snapshot')) {
    throw protocolError('install result is missing required fields')
  }
  if (typeof value.changed !== 'boolean') throw protocolError('install result changed is invalid')
  if (!isRecord(value.resolved)) throw protocolError('install result resolved is invalid')
  const resolved: Record<string, string> = {}
  for (const [id, version] of Object.entries(value.resolved)) {
    if (typeof version !== 'string') throw protocolError('install result resolved version is invalid')
    resolved[id] = version
  }
  if (!isRecord(value.granted)) throw protocolError('install result granted is invalid')
  const granted: Record<string, Grant[]> = {}
  for (const [id, grants] of Object.entries(value.granted)) {
    granted[id] = parseGrants(grants, `granted.${id}`)
  }
  return {
    plan: parseInstallPlan(value.plan),
    snapshot: parseTestbedState(value.snapshot),
    resolved,
    changed: value.changed,
    granted
  }
}

/** Validates an activate/deactivate response. */
export function parseActivationResult(value: unknown, id: string, active: boolean): ActivationResult {
  if (!isRecord(value) || value.ok !== true || value.id !== id || value.active !== active) {
    throw protocolError('testbed returned an invalid activation result')
  }
  return {ok: true, id, active}
}

/** Validates a reload response against an optional requested plugin id. */
export function parseReloadResult(value: unknown, expectedId?: string): ReloadResult {
  if (
    !isRecord(value) ||
    value.ok !== true ||
    !isPluginId(value.id) ||
    value.active !== true ||
    (expectedId !== undefined && value.id !== expectedId)
  ) {
    throw protocolError('testbed returned an invalid reload result')
  }
  return {ok: true, id: value.id, active: true}
}

/** Validates an uninstall response. */
export function parseUninstallResult(value: unknown, id: string): UninstallResult {
  if (!isRecord(value) || value.ok !== true || value.id !== id) {
    throw protocolError('testbed returned an invalid uninstall result')
  }
  return {ok: true, id}
}
