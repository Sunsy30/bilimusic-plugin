import {fail} from './errors.js'

const nameCharacters = /^[a-z0-9._-]+$/u
const labelCharacters = /^[a-z0-9-]+$/u

function isLower(char: string): boolean {
  return char >= 'a' && char <= 'z'
}

function isDigit(char: string): boolean {
  return char >= '0' && char <= '9'
}

/** Lowercases a directory name and replaces unsupported characters with '-'. */
export function sanitizePackageName(raw: string): string {
  const lower = raw.trim().toLowerCase()
  let result = ''
  let pendingDash = false
  for (const char of lower) {
    const allowed = isLower(char) || isDigit(char) || char === '-' || char === '.' || char === '_'
    if (allowed) {
      result += char
      pendingDash = false
    } else if (!pendingDash && result.length > 0) {
      result += '-'
      pendingDash = true
    }
  }
  const trimmed = trimSeparators(result)
  return trimmed.length === 0 ? 'my-plugin' : trimmed.slice(0, 214)
}

function trimSeparators(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && (value[start] === '.' || value[start] === '_' || value[start] === '-')) start += 1
  while (end > start && (value[end - 1] === '.' || value[end - 1] === '_' || value[end - 1] === '-')) end -= 1
  return value.slice(start, end)
}

/** Validates an npm package name as accepted by `pnpm install` and npm. */
export function validatePackageName(name: string): string {
  if (name.length > 214) fail(`Package name must be at most 214 characters: ${name}`)
  const scoped = name.startsWith('@')
  const parts = scoped ? name.slice(1).split('/') : [name]
  if (parts.length !== (scoped ? 2 : 1)) {
    fail(`Package name must be "name" or "@scope/name": ${name}`)
  }
  for (const part of parts) {
    if (part.length === 0 || !nameCharacters.test(part) || part.startsWith('.') || part.startsWith('_')) {
      fail(`Package name may only use lowercase letters, digits, ".", "_" and "-": ${name}`)
    }
  }
  return name
}

function isPluginLabel(label: string): boolean {
  if (label.length === 0 || label.length > 48 || !labelCharacters.test(label)) return false
  const first = label.charAt(0)
  const last = label.charAt(label.length - 1)
  return isLower(first) && (isLower(last) || isDigit(last))
}

export function isPluginId(value: string): boolean {
  const labels = value.split('.')
  return labels.length === 2 && labels.every(isPluginLabel)
}

export function validatePluginId(value: string): string {
  if (!isPluginId(value)) {
    fail(
      `Plugin id must look like "author.tool": two lowercase labels of letters, digits and hyphens, each starting with a letter and ending with a letter or digit: ${value}`
    )
  }
  return value
}

function toLocalId(value: string): string {
  let result = ''
  for (const char of value.toLowerCase()) {
    result += isLower(char) || isDigit(char) || char === '-' ? char : '-'
  }
  let trimmed = result.replace(/-+/gu, '-')
  while (trimmed.startsWith('-')) trimmed = trimmed.slice(1)
  while (trimmed.endsWith('-')) trimmed = trimmed.slice(0, -1)
  if (trimmed.length === 0) trimmed = 'plugin'
  if (!isLower(trimmed.charAt(0))) trimmed = `plugin-${trimmed}`
  let sliced = trimmed.slice(0, 48)
  while (sliced.endsWith('-')) sliced = sliced.slice(0, -1)
  return sliced
}

/**
 * Derives a two-label manifest id. Scoped package names require `--id` because
 * `@scope/name` is not a plugin id and must not be silently rewritten.
 */
export function defaultPluginId(packageName: string): string {
  if (packageName.startsWith('@')) {
    fail('Scoped package names need an explicit --id (for example --id acme.example)')
  }
  const labels = packageName.split('.')
  if (labels.length === 2 && labels.every(isPluginLabel)) return packageName
  return `author.${toLocalId(packageName)}`
}
