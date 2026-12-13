/** Matches the local source id rule shared with contribution ids. */
export const SOURCE_ID = /^[a-z][a-z0-9_-]{0,63}$/u

/** How a source is read. HTTP sources must use HTTPS. */
export type SourceKind = 'manual' | 'http'

/** Declared source kinds, in display order. */
export const SOURCE_KINDS: readonly SourceKind[] = ['manual', 'http']

/** Chunk sizing limits for one source. */
export const CHUNK_LIMITS = {minChars: 200, maxChars: 8000} as const

/** Chunking parameters stored with a source. */
export interface ChunkConfig {
  /** Maximum characters in one chunk. */
  maxChars: number
  /** Characters shared by neighbouring chunks; at most half of `maxChars`. */
  overlap: number
}

/** Validated knowledge source configuration. */
export interface SourceConfig {
  id: string
  title: string
  kind: SourceKind
  /** Local path/name for `manual`, HTTPS URL for `http`. */
  location: string
  chunk: ChunkConfig
  enabled: boolean
}

/** Validation failure with the dotted path of the offending field. */
export class SourceConfigError extends Error {
  readonly field: string

  constructor(field: string, message: string) {
    super(`${field}: ${message}`)
    this.name = 'SourceConfigError'
    this.field = field
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function expectRecord(value: unknown, field: string): Record<string, unknown> {
  if (!isRecord(value)) throw new SourceConfigError(field, 'must be an object')
  return value
}

function expectString(value: unknown, field: string, maxLength: number): string {
  if (typeof value !== 'string') throw new SourceConfigError(field, 'must be a string')
  const trimmed = value.trim()
  if (trimmed.length === 0) throw new SourceConfigError(field, 'must not be empty')
  if (trimmed.length > maxLength) throw new SourceConfigError(field, `must be at most ${String(maxLength)} characters`)
  return trimmed
}

function expectInteger(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new SourceConfigError(field, 'must be an integer')
  }
  if (value < min || value > max) {
    throw new SourceConfigError(field, `must be between ${String(min)} and ${String(max)}`)
  }
  return value
}

function expectBoolean(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw new SourceConfigError(field, 'must be a boolean')
  return value
}

function expectKind(value: unknown, field: string): SourceKind {
  if (typeof value !== 'string' || !SOURCE_KINDS.includes(value as SourceKind)) {
    throw new SourceConfigError(field, `must be one of ${SOURCE_KINDS.join(', ')}`)
  }
  return value as SourceKind
}

// The plugin backend runs in QuickJS, which has no WHATWG URL. Parse the
// authority with a small grammar so validation works in both realms.
const HOST_ASCII = /^[a-z\d\-._~%!$&'()*+,;=]$/iu
const HOST_BIDI = /^[\u200b-\u200f\u202a-\u202e\u2066-\u2069]$/u
const WHITESPACE = /^\s$/u
const PORT = /^\d{1,5}$/u

/** ASCII reg-name symbols, plus IDN code points that are not whitespace or bidi controls. */
function isHostChar(char: string): boolean {
  if (HOST_ASCII.test(char)) return true
  return (char.codePointAt(0) ?? 0) > 0x9f && !WHITESPACE.test(char) && !HOST_BIDI.test(char)
}

function isRegName(value: string): boolean {
  if (value.length === 0) return false
  for (const char of value) if (!isHostChar(char)) return false
  return true
}

function isIPv4(value: string): boolean {
  const parts = value.split('.')
  return parts.length === 4 && parts.every(part => /^\d{1,3}$/u.test(part) && Number(part) <= 255)
}

/** Counts IPv6 groups; an embedded IPv4 suffix counts as two groups. */
function groupCount(part: string): number | undefined {
  if (part.length === 0) return 0
  const groups = part.split(':')
  let count = 0
  for (const [index, group] of groups.entries()) {
    if (index === groups.length - 1 && group.includes('.')) {
      if (!isIPv4(group)) return undefined
      count += 2
    } else {
      if (!/^[\da-f]{1,4}$/u.test(group)) return undefined
      count += 1
    }
  }
  return count
}

function isIPv6(value: string): boolean {
  const text = value.toLowerCase()
  if (!/^[\da-f:.]+$/u.test(text) || !text.includes(':')) return false
  const [head, tail, extra] = text.split('::')
  if (extra !== undefined) return false
  const left = groupCount(head)
  const right = groupCount(tail ?? '')
  if (left === undefined || right === undefined) return false
  // Without "::" all eight groups are required; with it at least one is elided.
  return tail === undefined ? left === 8 : left + right < 8
}

/** An empty port (a trailing colon) is valid and ignored, as in WHATWG URL. */
function isPort(value: string): boolean {
  return value.length === 0 || (PORT.test(value) && Number(value) <= 65535)
}

function isHttpsAuthority(authority: string): boolean {
  if (authority.length === 0) return false
  if (authority.startsWith('[')) {
    const end = authority.indexOf(']')
    if (end < 0) return false
    const port = authority.slice(end + 1)
    if (port.length > 0 && (!port.startsWith(':') || !isPort(port.slice(1)))) return false
    return isIPv6(authority.slice(1, end))
  }
  const colon = authority.indexOf(':')
  const host = colon < 0 ? authority : authority.slice(0, colon)
  if (colon >= 0 && !isPort(authority.slice(colon + 1))) return false
  return isRegName(host)
}

function expectHttpLocation(value: unknown, field: string): string {
  const location = expectString(value, field, 2048)
  if (/^http:\/\//iu.test(location)) throw new SourceConfigError(field, 'must use https://')
  if (!/^https:\/\//iu.test(location)) throw new SourceConfigError(field, 'must be a valid HTTPS URL')
  const authority = location.slice('https://'.length).split(/[/?#]/u, 1)[0] ?? ''
  if (authority.includes('@')) throw new SourceConfigError(field, 'must not embed credentials')
  if (!isHttpsAuthority(authority)) throw new SourceConfigError(field, 'must be a valid HTTPS URL')
  return location
}

/**
 * Validates chunk parameters. Overlap must stay below half of the chunk so a
 * split always advances.
 *
 * @param value - Candidate chunk configuration.
 * @param field - Dotted path used in errors.
 * @returns Normalized chunk configuration.
 */
export function validateChunkConfig(value: unknown, field = 'chunk'): ChunkConfig {
  const record = expectRecord(value, field)
  const maxChars = expectInteger(record.maxChars, `${field}.maxChars`, CHUNK_LIMITS.minChars, CHUNK_LIMITS.maxChars)
  const overlap = expectInteger(record.overlap, `${field}.overlap`, 0, Math.floor(maxChars / 2))
  return {maxChars, overlap}
}

/**
 * Validates one source; `enabled` defaults to true.
 *
 * @param value - Candidate source configuration.
 * @param field - Dotted path used in errors.
 * @returns Normalized source configuration.
 */
export function validateSourceConfig(value: unknown, field = 'source'): SourceConfig {
  const record = expectRecord(value, field)
  const id = expectString(record.id, `${field}.id`, 64)
  if (!SOURCE_ID.test(id)) {
    throw new SourceConfigError(`${field}.id`, 'must start with a lowercase letter and use [a-z0-9_-]')
  }
  const title = expectString(record.title, `${field}.title`, 120)
  const kind = expectKind(record.kind, `${field}.kind`)
  const location =
    kind === 'http'
      ? expectHttpLocation(record.location, `${field}.location`)
      : expectString(record.location, `${field}.location`, 2048)
  const chunk = validateChunkConfig(record.chunk, `${field}.chunk`)
  const enabled = record.enabled === undefined ? true : expectBoolean(record.enabled, `${field}.enabled`)
  return {id, title, kind, location, chunk, enabled}
}

/**
 * Validates a source list and rejects duplicate ids.
 *
 * @param value - Candidate source list.
 * @returns Normalized sources in declaration order.
 */
export function validateSourceList(value: unknown): SourceConfig[] {
  if (!Array.isArray(value)) throw new SourceConfigError('sources', 'must be an array')
  const sources = value.map((item, index) => validateSourceConfig(item, `sources[${String(index)}]`))
  const seen = new Set<string>()
  for (const source of sources) {
    if (seen.has(source.id)) throw new SourceConfigError('sources', `duplicate id: ${source.id}`)
    seen.add(source.id)
  }
  return sources
}
