import {isPackagePath} from '@bilimusic/plugin-sdk/contract'
import {BmpluginError, fail} from './errors.js'

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function expectRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value)) fail(`${label} must be an object`)
  return value
}

export function expectString(value: unknown, label: string, maxLength = Number.POSITIVE_INFINITY): string {
  if (typeof value !== 'string') fail(`${label} must be a string`)
  if (value.length === 0) fail(`${label} must not be empty`)
  if (value.length > maxLength) fail(`${label} must be at most ${maxLength} characters`)
  return value
}

export function optionalString(
  value: unknown,
  label: string,
  maxLength = Number.POSITIVE_INFINITY
): string | undefined {
  if (value === undefined) return undefined
  return expectString(value, label, maxLength)
}

export function expectBoolean(value: unknown, label: string): boolean {
  if (typeof value !== 'boolean') fail(`${label} must be a boolean`)
  return value
}

export function expectArray(value: unknown, label: string): unknown[] {
  if (!Array.isArray(value)) fail(`${label} must be an array`)
  return value
}

export function expectStringArray(value: unknown, label: string, maxLength = Number.POSITIVE_INFINITY): string[] {
  return expectArray(value, label).map((item, index) => expectString(item, `${label}[${index}]`, maxLength))
}

export function expectEnum<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !allowed.includes(value as T)) {
    fail(`${label} must be one of: ${allowed.join(', ')}`)
  }
  return value as T
}

export function assertKnownKeys(value: Record<string, unknown>, allowed: readonly string[], label: string): void {
  const unknown = Object.keys(value).filter(key => !allowed.includes(key))
  if (unknown.length > 0) fail(`${label} has unknown field(s): ${unknown.join(', ')}`)
}

export function assertUnique(values: readonly string[], label: string): void {
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) fail(`${label} contains a duplicate value: ${value}`)
    seen.add(value)
  }
}

export function wrapError(error: unknown, message: string): BmpluginError {
  if (error instanceof BmpluginError) return error
  const detail = error instanceof Error ? error.message : String(error)
  return new BmpluginError(`${message}: ${detail}`, {cause: error})
}

const pluginLabelChars = /^[a-z0-9-]+$/
const localIdPattern = /^[a-z][a-z0-9_-]{0,63}$/
const versionComponent = /^(?:0|[1-9]\d{0,8})$/

function isPluginLabel(label: string): boolean {
  if (label.length === 0 || label.length > 48) return false
  const first = label.charAt(0)
  const last = label.charAt(label.length - 1)
  const isLower = (char: string): boolean => char >= 'a' && char <= 'z'
  const isDigit = (char: string): boolean => char >= '0' && char <= '9'
  return isLower(first) && (isLower(last) || isDigit(last)) && pluginLabelChars.test(label)
}

export function isPluginId(value: string): boolean {
  const labels = value.split('.')
  return labels.length === 2 && labels.every(label => isPluginLabel(label))
}

export function expectUiEntry(value: unknown, label: string): string {
  if (!isPackagePath(value) || !/^code\/.+\.js$/u.test(value) || value === 'code/main.js') {
    fail(`${label} must be code/<name>.js and distinct from the backend entry code/main.js`)
  }
  return value
}

export function expectPluginId(value: unknown, label: string): string {
  const id = expectString(value, label, 97)
  if (!isPluginId(id)) fail(`${label} must look like "author.tool" (lowercase letters, digits and hyphens)`)
  return id
}

export function expectLocalId(value: unknown, label: string): string {
  const id = expectString(value, label, 64)
  if (!localIdPattern.test(id)) fail(`${label} must match ${localIdPattern.source}`)
  return id
}

export function isVersion(value: string): boolean {
  const components = value.split('.')
  return components.length === 3 && components.every(component => versionComponent.test(component))
}

export function expectVersion(value: unknown, label: string): string {
  const version = expectString(value, label, 32)
  if (!isVersion(version)) fail(`${label} must be a plain x.y.z version without pre-release or build metadata`)
  return version
}

export function expectInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(`${label} must be a safe integer`)
  return value
}

export {fail}
