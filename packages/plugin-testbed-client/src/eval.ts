import {FRAME_LIMIT, HIDE_DEEP} from './contract.js'
import type {HiddenDeep, HiddenDeepReason, Raw} from './contract.js'
import {TestbedError} from './errors.js'
import type {EvalConfig, EvalOptions} from './types.js'
import {isPluginId, isRecord} from './validate.js'

export const DEFAULT_EVAL_MAX_DEPTH = 5
export const DEFAULT_EVAL_MAX_LENGTH = FRAME_LIMIT
export const DEFAULT_EVAL_TIMEOUT_MS = 2000
export const MAX_EVAL_TIMEOUT_MS = 10_000

const INSPECT_SYMBOL = Symbol.for('nodejs.util.inspect.custom')
const sentinelInfo = new WeakMap<object, {path: string; reason: HiddenDeepReason}>()

/** Resolved evaluation limits with all defaults applied. */
export interface ResolvedEvalConfig {
  readonly maxDepth: number
  readonly maxLength: number
}

function invalidArgument(message: string): TestbedError {
  return new TestbedError('invalid_argument', message)
}

function validateMaxDepth(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 2) {
    throw invalidArgument(`${label} must be an integer >= 2`)
  }
  return value
}

function validateMaxLength(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > FRAME_LIMIT) {
    throw invalidArgument(`${label} must be an integer between 1 and ${String(FRAME_LIMIT)}`)
  }
  return value
}

function validateTimeout(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > MAX_EVAL_TIMEOUT_MS) {
    throw invalidArgument(`${label} must be an integer between 1 and ${String(MAX_EVAL_TIMEOUT_MS)}`)
  }
  return value
}

/** Validates an eval config object, rejecting unknown keys and invalid bounds. */
export function normalizeEvalConfig(value: unknown, label = 'evalConfig'): EvalConfig {
  if (!isRecord(value)) throw invalidArgument(`${label} must be an object`)
  for (const key of Object.keys(value)) {
    if (key !== 'maxDepth' && key !== 'maxLength') {
      throw invalidArgument(`${label} has an unknown field: ${key}`)
    }
  }
  const result: EvalConfig = {}
  if (value.maxDepth !== undefined) result.maxDepth = validateMaxDepth(value.maxDepth, `${label}.maxDepth`)
  if (value.maxLength !== undefined) result.maxLength = validateMaxLength(value.maxLength, `${label}.maxLength`)
  return result
}

/** Merges config levels from lowest to highest precedence and applies core defaults. */
export function resolveEvalConfig(...levels: readonly (EvalConfig | undefined)[]): ResolvedEvalConfig {
  let maxDepth = DEFAULT_EVAL_MAX_DEPTH
  let maxLength = DEFAULT_EVAL_MAX_LENGTH
  for (const [index, level] of levels.entries()) {
    if (level === undefined) continue
    const normalized = normalizeEvalConfig(level, `evalConfig[${String(index)}]`)
    if (normalized.maxDepth !== undefined) maxDepth = normalized.maxDepth
    if (normalized.maxLength !== undefined) maxLength = normalized.maxLength
  }
  return {maxDepth, maxLength}
}

export interface NormalizedEvalRequest {
  readonly wireParams: Record<string, unknown>
  readonly config: ResolvedEvalConfig
}

/** Validates eval arguments and builds the wire request parameters. */
export function buildEvalRequest(
  expression: unknown,
  options: EvalOptions | undefined,
  base: ResolvedEvalConfig
): NormalizedEvalRequest {
  if (typeof expression !== 'string') throw invalidArgument('expression must be a string')
  if (options !== undefined && !isRecord(options)) throw invalidArgument('eval options must be an object')
  const raw = options ?? {}
  for (const key of Object.keys(raw)) {
    if (!['plugin', 'timeoutMs', 'maxDepth', 'maxLength'].includes(key)) {
      throw invalidArgument(`eval options has an unknown field: ${key}`)
    }
  }
  let plugin: string | undefined
  if (raw.plugin !== undefined) {
    if (!isPluginId(raw.plugin)) throw invalidArgument('eval plugin must look like "author.tool"')
    plugin = raw.plugin
  }
  const timeoutMs =
    raw.timeoutMs === undefined ? DEFAULT_EVAL_TIMEOUT_MS : validateTimeout(raw.timeoutMs, 'eval timeoutMs')
  const maxDepth = raw.maxDepth === undefined ? base.maxDepth : validateMaxDepth(raw.maxDepth, 'eval maxDepth')
  const maxLength = raw.maxLength === undefined ? base.maxLength : validateMaxLength(raw.maxLength, 'eval maxLength')
  const wireParams: Record<string, unknown> = {expression, timeoutMs, maxDepth, maxLength}
  if (plugin !== undefined) wireParams.plugin = plugin
  return {wireParams, config: {maxDepth, maxLength}}
}

function hideDeepAccess(path: string, property: PropertyKey): TestbedError {
  const name = typeof property === 'symbol' ? (property.description ?? 'symbol') : property
  return new TestbedError(
    'hide_deep_access',
    `cannot read "${name}" on a hidden-depth marker at ${path}; use isHiddenDeep() or re-evaluate with a larger maxDepth`,
    {details: {path, property: name}}
  )
}

function createHiddenDeep(path: string): HiddenDeep {
  const target = Object.create(null) as Record<PropertyKey, unknown>
  Object.defineProperty(target, INSPECT_SYMBOL, {
    value: () => '<hideDeep>',
    enumerable: false,
    configurable: false,
    writable: false
  })
  const info = {path, reason: 'maxDepth' as const}
  const proxy = new Proxy(target, {
    get(_target, property): unknown {
      if (property === 'path') return info.path
      if (property === 'reason') return info.reason
      if (property === HIDE_DEEP) return true
      if (property === 'toJSON') return () => '<hideDeep>'
      if (property === 'toString') return () => '<hideDeep>'
      if (property === 'then') return undefined
      if (property === INSPECT_SYMBOL) return () => '<hideDeep>'
      if (property === Symbol.toPrimitive) {
        return (hint: string) => {
          if (hint === 'number') throw hideDeepAccess(info.path, 'valueOf')
          return '<hideDeep>'
        }
      }
      throw hideDeepAccess(info.path, property)
    }
  }) as unknown as HiddenDeep
  sentinelInfo.set(proxy, info)
  return proxy
}

/** Returns true when `value` is a hidden-depth marker created by this client. */
export function isHiddenDeep(value: unknown): value is HiddenDeep {
  return typeof value === 'object' && value !== null && sentinelInfo.has(value)
}

function checkRawPrimitive(current: unknown): boolean {
  if (current === null || typeof current === 'string' || typeof current === 'boolean') return true
  if (typeof current === 'number') {
    if (!Number.isFinite(current)) throw new TestbedError('protocol_error', 'eval result contains a non-finite number')
    return true
  }
  if (typeof current !== 'object') {
    throw new TestbedError('protocol_error', 'eval result is not a Raw value')
  }
  return false
}

function validateRaw(value: unknown): void {
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    if (checkRawPrimitive(current)) continue
    if (Array.isArray(current)) {
      for (const item of current) stack.push(item)
      continue
    }
    const record = current as Record<string, unknown>
    for (const key of Object.keys(record)) stack.push(record[key])
  }
}

function stringJsonBytes(value: string): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

function numberJsonBytes(value: number): number {
  return Buffer.byteLength(JSON.stringify(value), 'utf8')
}

function rawScalarBytes(current: unknown): number | undefined {
  if (typeof current === 'string') return stringJsonBytes(current)
  if (current === null) return 4
  if (typeof current === 'boolean') return current ? 4 : 5
  if (typeof current === 'number') return numberJsonBytes(current)
  return undefined
}

function enqueueArray(current: readonly unknown[], stack: unknown[]): number {
  for (let index = current.length - 1; index >= 0; index -= 1) stack.push(current[index])
  return 2 + Math.max(0, current.length - 1)
}

function enqueueObject(current: Record<string, unknown>, stack: unknown[]): number {
  const keys = Object.keys(current)
  let bytes = 2 + Math.max(0, keys.length - 1)
  for (let index = keys.length - 1; index >= 0; index -= 1) {
    const key = keys[index]
    if (key === undefined) continue
    bytes += stringJsonBytes(key) + 1
    stack.push(current[key])
  }
  return bytes
}

function estimateRawBytes(value: unknown): number {
  let bytes = 0
  const stack: unknown[] = [value]
  while (stack.length > 0) {
    const current = stack.pop()
    const scalar = rawScalarBytes(current)
    if (scalar !== undefined) {
      bytes += scalar
      continue
    }
    if (Array.isArray(current)) {
      bytes += enqueueArray(current as readonly unknown[], stack)
      continue
    }
    if (isRecord(current)) bytes += enqueueObject(current, stack)
  }
  return bytes
}

function estimateEvalBytes(value: unknown, hideDeep: readonly string[]): number {
  // {"value":<v>,"hideDeep":<h>}
  let bytes = 24 + estimateRawBytes(value)
  bytes += Math.max(0, hideDeep.length - 1)
  for (const pointer of hideDeep) bytes += stringJsonBytes(pointer)
  return bytes
}

function decodePointer(pointer: string): string[] {
  if (!pointer.startsWith('/')) {
    throw new TestbedError('protocol_error', 'eval hideDeep pointer must start with "/"')
  }
  const segments = pointer.slice(1).split('/')
  return segments.map(segment => {
    if (/~(?:[^01]|$)/u.test(segment)) {
      throw new TestbedError('protocol_error', 'eval hideDeep pointer contains an invalid escape')
    }
    return segment.replaceAll('~1', '/').replaceAll('~0', '~')
  })
}

type PointerTarget =
  | {readonly kind: 'array'; readonly parent: unknown[]; readonly index: number}
  | {readonly kind: 'object'; readonly parent: Record<string, unknown>; readonly key: string}

function arrayPointerIndex(segment: string, length?: number): number {
  if (!/^(?:0|[1-9]\d*)$/u.test(segment)) {
    throw new TestbedError('protocol_error', 'eval hideDeep array index is invalid')
  }
  const position = Number(segment)
  if (length !== undefined && position >= length) {
    throw new TestbedError('protocol_error', 'eval hideDeep pointer is out of range')
  }
  return position
}

function descendPointer(current: unknown, segment: string): unknown {
  if (Array.isArray(current)) return (current as unknown[])[arrayPointerIndex(segment, current.length)]
  if (isRecord(current)) {
    if (!Object.hasOwn(current, segment)) {
      throw new TestbedError('protocol_error', 'eval hideDeep pointer does not exist')
    }
    return current[segment]
  }
  throw new TestbedError('protocol_error', 'eval hideDeep pointer descends into a primitive')
}

function resolvePointerParent(root: unknown, segments: readonly string[]): PointerTarget {
  let current: unknown = root
  for (let index = 0; index < segments.length - 1; index += 1) {
    const segment = segments[index]
    if (segment === undefined) throw new TestbedError('protocol_error', 'eval hideDeep pointer is empty')
    current = descendPointer(current, segment)
  }
  const last = segments.at(-1)
  if (last === undefined) throw new TestbedError('protocol_error', 'eval hideDeep pointer is empty')
  if (Array.isArray(current)) {
    const parent = current as unknown[]
    return {kind: 'array', parent, index: arrayPointerIndex(last, parent.length)}
  }
  if (isRecord(current)) {
    if (!Object.hasOwn(current, last)) {
      throw new TestbedError('protocol_error', 'eval hideDeep pointer does not exist')
    }
    return {kind: 'object', parent: current, key: last}
  }
  throw new TestbedError('protocol_error', 'eval hideDeep pointer descends into a primitive')
}

function validateHideDeep(value: unknown, hideDeep: unknown): string[] {
  if (!Array.isArray(hideDeep) || !hideDeep.every(item => typeof item === 'string')) {
    throw new TestbedError('protocol_error', 'eval result hideDeep must be a string array')
  }
  const seen = new Set<string>()
  const pointers: string[] = []
  for (const pointer of hideDeep) {
    if (pointer.length === 0 || seen.has(pointer)) {
      throw new TestbedError('protocol_error', 'eval result contains an invalid hideDeep pointer')
    }
    seen.add(pointer)
    pointers.push(pointer)
  }
  for (const pointer of pointers) {
    const segments = decodePointer(pointer)
    const target = resolvePointerParent(value, segments)
    const targetValue = target.kind === 'array' ? target.parent[target.index] : target.parent[target.key]
    if (targetValue !== null) {
      throw new TestbedError('protocol_error', 'eval hideDeep pointer does not point at a placeholder')
    }
  }
  return pointers
}

function restoreHiddenDeep(value: Raw, hideDeep: readonly string[]): Raw {
  for (const pointer of hideDeep) {
    const segments = decodePointer(pointer)
    const target = resolvePointerParent(value, segments)
    if (target.kind === 'array') {
      target.parent[target.index] = createHiddenDeep(pointer)
    } else {
      target.parent[target.key] = createHiddenDeep(pointer)
    }
  }
  return value
}

function readEvalError(error: unknown): TestbedError {
  if (!isRecord(error) || typeof error.code !== 'string' || typeof error.message !== 'string') {
    return new TestbedError('protocol_error', 'testbed eval returned a malformed error')
  }
  return new TestbedError(error.code, error.message, {
    ...(error.details === undefined ? {} : {details: error.details})
  })
}

/** Validates a successful eval result, restores hidden-depth markers, and returns the value. */
export function parseEvalResult(result: unknown, config: ResolvedEvalConfig): Raw {
  if (!isRecord(result)) throw new TestbedError('protocol_error', 'testbed eval result must be an object')
  // Canonical success result is `{value, hideDeep}`; unknown fields are ignored.
  // Failure frames with `{ok: false, error}` or an error without a value still pass
  // through the remote error.
  if (result.ok === false) throw readEvalError(result.error)
  if (result.error !== undefined && !Object.hasOwn(result, 'value')) throw readEvalError(result.error)
  if (!Object.hasOwn(result, 'value') || !Object.hasOwn(result, 'hideDeep')) {
    throw new TestbedError('protocol_error', 'testbed eval result is missing value or hideDeep')
  }
  const value = result.value
  validateRaw(value)
  const pointers = validateHideDeep(value, result.hideDeep)
  const estimated = estimateEvalBytes(value, pointers)
  if (estimated > config.maxLength) {
    throw new TestbedError('eval_result_too_large', 'eval result exceeds maxLength', {
      details: {estimatedLength: estimated, maxLength: config.maxLength}
    })
  }
  const actual = Buffer.byteLength(JSON.stringify({value, hideDeep: pointers}), 'utf8')
  if (actual > config.maxLength) {
    throw new TestbedError('eval_result_too_large', 'eval result exceeds maxLength', {
      details: {estimatedLength: actual, maxLength: config.maxLength}
    })
  }
  return restoreHiddenDeep(value as Raw, pointers)
}
