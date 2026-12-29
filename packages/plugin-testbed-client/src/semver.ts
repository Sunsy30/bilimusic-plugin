/** Parsed semantic version (build metadata is ignored for precedence). */
export interface SemVer {
  major: number
  minor: number
  patch: number
  prerelease: readonly (string | number)[]
  build: readonly string[]
}

type ComparatorOp = '=' | '>' | '>=' | '<' | '<=' | '~' | '^' | '*'

interface PartialVersion {
  parts: readonly number[]
  wildcard: boolean
  prerelease: readonly (string | number)[]
  build: readonly string[]
}

interface Comparator {
  op: ComparatorOp
  partial?: PartialVersion
}

const NUMERIC = /^(?:0|[1-9]\d*)$/u
const IDENTIFIER = /^[0-9A-Za-z-]+$/u

function parsePrerelease(value: string | undefined): (string | number)[] {
  if (value === undefined) return []
  if (value.length === 0) throw new Error('empty prerelease')
  const result: (string | number)[] = []
  for (const part of value.split('.')) {
    if (part.length === 0 || !IDENTIFIER.test(part)) throw new Error('invalid prerelease')
    if (/^\d+$/u.test(part)) {
      if (!NUMERIC.test(part)) throw new Error('leading zero in prerelease')
      result.push(Number(part))
    } else {
      result.push(part)
    }
  }
  return result
}

function parseBuild(value: string | undefined): string[] {
  if (value === undefined) return []
  if (value.length === 0) throw new Error('empty build metadata')
  const parts = value.split('.')
  for (const part of parts) {
    if (part.length === 0 || !IDENTIFIER.test(part)) throw new Error('invalid build metadata')
  }
  return parts
}

function splitVersionSuffix(value: string): {
  core: string
  prereleaseText: string | undefined
  buildText: string | undefined
} {
  const plusIndex = value.indexOf('+')
  const withoutBuild = plusIndex >= 0 ? value.slice(0, plusIndex) : value
  const buildText = plusIndex >= 0 ? value.slice(plusIndex + 1) : undefined
  const dashIndex = withoutBuild.indexOf('-')
  const core = dashIndex >= 0 ? withoutBuild.slice(0, dashIndex) : withoutBuild
  const prereleaseText = dashIndex >= 0 ? withoutBuild.slice(dashIndex + 1) : undefined
  return {core, prereleaseText, buildText}
}

/** Parses an exact semantic version such as `1.2.3` or `1.2.3-beta.1+build`. */
export function parseVersion(value: string): SemVer | undefined {
  const {core, prereleaseText, buildText} = splitVersionSuffix(value)
  const parts = core.split('.')
  if (parts.length !== 3 || !parts.every(part => NUMERIC.test(part))) return undefined
  const [majorText, minorText, patchText] = parts
  if (majorText === undefined || minorText === undefined || patchText === undefined) return undefined
  try {
    return {
      major: Number(majorText),
      minor: Number(minorText),
      patch: Number(patchText),
      prerelease: parsePrerelease(prereleaseText),
      build: parseBuild(buildText)
    }
  } catch {
    return undefined
  }
}

/** Returns true when `value` is an exact semantic version. */
export function isValidVersion(value: string): boolean {
  return parseVersion(value) !== undefined
}

function compareIdentifiers(left: string | number, right: string | number): number {
  if (typeof left === 'number' && typeof right === 'number') return left - right
  if (typeof left === 'number') return -1
  if (typeof right === 'number') return 1
  if (left < right) return -1
  if (left > right) return 1
  return 0
}

/** Compares two semantic versions using semver precedence. */
export function compareVersions(left: SemVer, right: SemVer): number {
  if (left.major !== right.major) return left.major - right.major
  if (left.minor !== right.minor) return left.minor - right.minor
  if (left.patch !== right.patch) return left.patch - right.patch
  if (left.prerelease.length === 0 && right.prerelease.length === 0) return 0
  if (left.prerelease.length === 0) return 1
  if (right.prerelease.length === 0) return -1
  const length = Math.max(left.prerelease.length, right.prerelease.length)
  for (let index = 0; index < length; index += 1) {
    const leftPart = left.prerelease[index]
    const rightPart = right.prerelease[index]
    if (leftPart === undefined) return -1
    if (rightPart === undefined) return 1
    const order = compareIdentifiers(leftPart, rightPart)
    if (order !== 0) return order
  }
  return 0
}

interface PartialNumbers {
  readonly parts: number[]
  readonly wildcard: boolean
}

function parsePartialNumbers(text: string): PartialNumbers | undefined {
  const rawParts = text.split('.')
  if (rawParts.length > 3) return undefined
  const parts: number[] = []
  let wildcard = false
  for (const raw of rawParts) {
    if (raw === '*' || raw === 'x' || raw === 'X') {
      wildcard = true
      continue
    }
    if (wildcard || !NUMERIC.test(raw)) return undefined
    parts.push(Number(raw))
  }
  if (parts.length === 0 && !wildcard) return undefined
  return {parts, wildcard}
}

function parsePartial(text: string): PartialVersion | undefined {
  const {core, prereleaseText, buildText} = splitVersionSuffix(text)
  if (core.length === 0) return undefined
  const numbers = parsePartialNumbers(core)
  if (numbers === undefined) return undefined
  if (numbers.wildcard && prereleaseText !== undefined) return undefined
  try {
    return {
      parts: numbers.parts,
      wildcard: numbers.wildcard,
      prerelease: parsePrerelease(prereleaseText),
      build: parseBuild(buildText)
    }
  } catch {
    return undefined
  }
}

function versionFromPartial(partial: PartialVersion, fill: number): SemVer {
  return {
    major: partial.parts[0] ?? fill,
    minor: partial.parts[1] ?? fill,
    patch: partial.parts[2] ?? fill,
    prerelease: partial.prerelease,
    build: []
  }
}

function lowerBound(partial: PartialVersion): SemVer {
  return versionFromPartial(partial, 0)
}

function upperBoundCaret(partial: PartialVersion): SemVer {
  const [major = 0, minor = 0, patch = 0] = partial.parts
  const specified = partial.parts.length
  if (major > 0 || specified === 1) {
    if (major === 0 && specified === 1) return {major: 1, minor: 0, patch: 0, prerelease: [], build: []}
    return {major: major + 1, minor: 0, patch: 0, prerelease: [], build: []}
  }
  if (minor > 0 || specified === 2) {
    if (major === 0 && minor === 0 && specified === 2) {
      return {major: 0, minor: 1, patch: 0, prerelease: [], build: []}
    }
    return {major: 0, minor: minor + 1, patch: 0, prerelease: [], build: []}
  }
  return {major: 0, minor: 0, patch: patch + 1, prerelease: [], build: []}
}

function upperBoundTilde(partial: PartialVersion): SemVer {
  const [major = 0, minor = 0] = partial.parts
  if (partial.parts.length >= 2) {
    return {major, minor: minor + 1, patch: 0, prerelease: [], build: []}
  }
  return {major: major + 1, minor: 0, patch: 0, prerelease: [], build: []}
}

function upperBoundWildcard(partial: PartialVersion): SemVer {
  const [major = 0, minor = 0] = partial.parts
  if (partial.parts.length >= 2) {
    return {major, minor: minor + 1, patch: 0, prerelease: [], build: []}
  }
  if (partial.parts.length === 1) {
    return {major: major + 1, minor: 0, patch: 0, prerelease: [], build: []}
  }
  return {major: Number.MAX_SAFE_INTEGER, minor: 0, patch: 0, prerelease: [], build: []}
}

function nextAfterPartial(partial: PartialVersion): SemVer {
  return upperBoundWildcard(partial)
}

function compareAtLeast(version: SemVer, bound: SemVer): boolean {
  return compareVersions(version, bound) >= 0
}

function compareLess(version: SemVer, bound: SemVer): boolean {
  return compareVersions(version, bound) < 0
}

function matchesComparator(version: SemVer, comparator: Comparator): boolean {
  if (comparator.op === '*') return true
  const partial = comparator.partial
  if (partial === undefined) return false
  const low = lowerBound(partial)
  switch (comparator.op) {
    case '=':
      if (partial.parts.length === 3) return compareVersions(version, low) === 0
      return compareAtLeast(version, low) && compareLess(version, upperBoundWildcard(partial))
    case '>':
      if (partial.parts.length === 3) return compareVersions(version, low) > 0
      return compareAtLeast(version, nextAfterPartial(partial))
    case '>=':
      return compareAtLeast(version, low)
    case '<':
      return compareLess(version, low)
    case '<=':
      if (partial.parts.length === 3) return compareVersions(version, low) <= 0
      return compareLess(version, nextAfterPartial(partial))
    case '~':
      return compareAtLeast(version, low) && compareLess(version, upperBoundTilde(partial))
    case '^':
      return compareAtLeast(version, low) && compareLess(version, upperBoundCaret(partial))
    default:
      return false
  }
}

function parseComparator(text: string): Comparator | undefined {
  const trimmed = text.trim()
  if (trimmed.length === 0) return undefined
  if (trimmed === '*' || trimmed === 'x' || trimmed === 'X') return {op: '*'}
  const operators: readonly [string, ComparatorOp][] = [
    ['>=', '>='],
    ['<=', '<='],
    ['>', '>'],
    ['<', '<'],
    ['=', '='],
    ['~', '~'],
    ['^', '^']
  ]
  let explicitOp: ComparatorOp | undefined
  let rest = trimmed
  for (const [prefix, mapped] of operators) {
    if (trimmed.startsWith(prefix)) {
      explicitOp = mapped
      rest = trimmed.slice(prefix.length).trim()
      break
    }
  }
  if (rest.length === 0) return undefined
  if (rest === '*' || rest === 'x' || rest === 'X') return {op: '*'}
  const partial = parsePartial(rest)
  if (partial === undefined) return undefined
  if (explicitOp === undefined && partial.wildcard) return {op: '=', partial}
  return {op: explicitOp ?? '^', partial}
}

/** Parsed semver range, following Cargo's comma-separated comparator syntax. */
export interface SemVerRange {
  raw: string
  comparators: readonly Comparator[]
}

/** Parses a semver range such as `^1.2`, `>=1.0.0, <2.0.0` or `*`. */
export function parseRange(text: string): SemVerRange | undefined {
  if (typeof text !== 'string' || text.trim().length === 0) return undefined
  const comparators: Comparator[] = []
  for (const part of text.split(',')) {
    const comparator = parseComparator(part)
    if (comparator === undefined) return undefined
    comparators.push(comparator)
  }
  return {raw: text, comparators}
}

/** Returns true when `version` satisfies `range` (prereleases follow Cargo rules). */
export function satisfiesVersion(version: SemVer | string, range: SemVerRange | string): boolean {
  const parsedVersion = typeof version === 'string' ? parseVersion(version) : version
  const parsedRange = typeof range === 'string' ? parseRange(range) : range
  if (parsedVersion === undefined || parsedRange === undefined) return false
  if (!parsedRange.comparators.every(comparator => matchesComparator(parsedVersion, comparator))) {
    return false
  }
  if (parsedVersion.prerelease.length === 0) return true
  return parsedRange.comparators.some(comparator => {
    const partial = comparator.partial
    if (partial === undefined || partial.prerelease.length === 0) return false
    return (
      partial.parts[0] === parsedVersion.major &&
      (partial.parts[1] ?? 0) === parsedVersion.minor &&
      (partial.parts[2] ?? 0) === parsedVersion.patch
    )
  })
}
