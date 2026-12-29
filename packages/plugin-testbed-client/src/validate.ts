import {TestbedError} from './errors.js'
import type {DependencyEntry, DependencyValue, PluginPlatform} from './types.js'

export const MAX_DEPENDENCIES = 24
export const MAX_FALLBACK_PATHS = 16
export const MAX_RANGE_LENGTH = 160
export const MAX_PATH_LENGTH = 1024

export const PLUGIN_PLATFORMS: readonly PluginPlatform[] = [
  'macos',
  'windows',
  'linux',
  'ios',
  'android',
  'car',
  'harmony'
]

const platformSet = new Set<string>(PLUGIN_PLATFORMS)
const pluginLabelChars = /^[a-z0-9-]+$/u

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isPluginLabel(label: string): boolean {
  if (label.length === 0 || label.length > 48) return false
  const first = label.charAt(0)
  const last = label.charAt(label.length - 1)
  const lower = (char: string): boolean => char >= 'a' && char <= 'z'
  const digit = (char: string): boolean => char >= '0' && char <= '9'
  return lower(first) && (lower(last) || digit(last)) && pluginLabelChars.test(label)
}

/** Checks the plugin id shape shared by the SDK and the host (`author.tool`). */
export function isPluginId(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const labels = value.split('.')
  return labels.length === 2 && labels.every(label => isPluginLabel(label))
}

export function assertPluginId(value: unknown, label: string): string {
  if (!isPluginId(value)) {
    throw new TestbedError('invalid_argument', `${label} must look like "author.tool"`)
  }
  return value
}

function expectString(value: unknown, label: string, maxLength = Number.POSITIVE_INFINITY): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new TestbedError(
      'invalid_argument',
      `${label} must be a non-empty string of at most ${String(maxLength)} characters`
    )
  }
  return value
}

function expectPlatformList(value: unknown, label: string): PluginPlatform[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new TestbedError('invalid_argument', `${label} must be a non-empty platform array`)
  }
  const result: PluginPlatform[] = []
  const seen = new Set<string>()
  for (const item of value) {
    if (typeof item !== 'string' || !platformSet.has(item)) {
      throw new TestbedError('invalid_argument', `${label} contains an unsupported platform`)
    }
    if (seen.has(item)) throw new TestbedError('invalid_argument', `${label} contains duplicate platforms`)
    seen.add(item)
    result.push(item as PluginPlatform)
  }
  return result
}

function normalizeEntry(value: unknown, label: string): DependencyEntry {
  if (!isRecord(value)) throw new TestbedError('invalid_argument', `${label} must be a string or object`)
  for (const key of Object.keys(value)) {
    if (!['range', 'optional', 'platforms', 'path', 'fallbackPath'].includes(key)) {
      throw new TestbedError('invalid_argument', `${label} has an unknown field: ${key}`)
    }
  }
  const result: DependencyEntry = {
    range: expectString(value.range, `${label}.range`, MAX_RANGE_LENGTH)
  }
  if (value.optional !== undefined) {
    if (typeof value.optional !== 'boolean') {
      throw new TestbedError('invalid_argument', `${label}.optional must be a boolean`)
    }
    result.optional = value.optional
  }
  if (value.platforms !== undefined) {
    result.platforms = expectPlatformList(value.platforms, `${label}.platforms`)
  }
  if (value.path !== undefined) {
    result.path = expectString(value.path, `${label}.path`, MAX_PATH_LENGTH)
  }
  if (value.fallbackPath !== undefined) {
    result.fallbackPath = expectString(value.fallbackPath, `${label}.fallbackPath`, MAX_PATH_LENGTH)
  }
  return result
}

/** Validates and normalizes a direct dependency map from config or call options. */
export function normalizeDependencyMap(
  value: unknown,
  label = 'dependencies'
): Readonly<Record<string, DependencyValue>> {
  if (!isRecord(value)) throw new TestbedError('invalid_argument', `${label} must be an object`)
  const entries = Object.entries(value)
  if (entries.length > MAX_DEPENDENCIES) {
    throw new TestbedError('invalid_argument', `${label} supports at most ${String(MAX_DEPENDENCIES)} entries`)
  }
  const result: Record<string, DependencyValue> = {}
  for (const [id, dependency] of entries) {
    assertPluginId(id, `${label} key`)
    if (typeof dependency === 'string') {
      result[id] = expectString(dependency, `${label}.${id}`, MAX_RANGE_LENGTH)
    } else {
      result[id] = normalizeEntry(dependency, `${label}.${id}`)
    }
  }
  return result
}

/** Validates and normalizes top-level fallback roots. */
export function normalizeFallbackPaths(value: unknown, label = 'fallbackPaths'): readonly string[] {
  if (!Array.isArray(value)) throw new TestbedError('invalid_argument', `${label} must be an array`)
  if (value.length > MAX_FALLBACK_PATHS) {
    throw new TestbedError('invalid_argument', `${label} supports at most ${String(MAX_FALLBACK_PATHS)} entries`)
  }
  const result: string[] = []
  const seen = new Set<string>()
  for (const [index, item] of value.entries()) {
    const path = expectString(item, `${label}[${String(index)}]`, MAX_PATH_LENGTH)
    if (seen.has(path)) throw new TestbedError('invalid_argument', `${label} contains a duplicate path`)
    seen.add(path)
    result.push(path)
  }
  return result
}

/** Returns the dependency entry view for a string or object dependency value. */
export function dependencyEntry(value: DependencyValue): DependencyEntry {
  return typeof value === 'string' ? {range: value} : value
}
