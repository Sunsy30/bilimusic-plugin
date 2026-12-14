/**
 * HTTPS location grammar shared by source configuration and manifest
 * validation. The plugin backend runs in QuickJS, which has no WHATWG `URL`,
 * so both sides must agree on a small URL-free parser instead of one using
 * `new URL` and the other a custom grammar.
 */

const HOST_ASCII = /^[a-z\d\-._~%!$&'()*+,;=]$/iu
const HOST_BIDI = /^[\u200b-\u200f\u202a-\u202e\u2066-\u2069]$/u
const WHITESPACE = /^\s$/u
const PORT = /^\d{1,5}$/u
const HTTPS = /^https:\/\//iu
const HTTP = /^http:\/\//iu

/** Why a location is not an acceptable HTTPS URL. */
export type HttpsLocationProblem = 'scheme' | 'credentials' | 'invalid'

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

/**
 * Classifies an HTTPS URL without relying on WHATWG `URL`. A value that
 * returns `undefined` is safe to store in a source configuration and in a
 * manifest; anything else must be rejected by both callers.
 *
 * @param value - Candidate URL, as it will be stored.
 * @returns The problem, or `undefined` when the URL is acceptable.
 */
export function httpsLocationProblem(value: string): HttpsLocationProblem | undefined {
  if (HTTP.test(value)) return 'scheme'
  if (!HTTPS.test(value)) return 'invalid'
  const authority = value.slice('https://'.length).split(/[/?#]/u, 1)[0] ?? ''
  if (authority.includes('@')) return 'credentials'
  if (!isHttpsAuthority(authority)) return 'invalid'
  return undefined
}
