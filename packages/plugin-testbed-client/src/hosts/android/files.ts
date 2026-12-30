import {randomBytes} from 'node:crypto'
import type {AndroidProfileMarker, ExitRecord, LaunchFailureRecord} from '../../contract.js'
import {LAUNCH_FAILURE_REASONS, TESTBED_CONTRACT} from '../../contract.js'
import type {AndroidProfileOptions} from '../../environment.js'
import {TestbedError} from '../../errors.js'

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u
const LAUNCH_ID_PATTERN = /^[0-9a-f]{32}$/u

/** Device-side relative paths for one testbed profile. */
export interface AndroidProfilePaths {
  mode: 'ephemeral' | 'named'
  id: string
  /** Relative to the app data directory. */
  rootRelative: string
  /** Relative to the app data directory. */
  runRelative: string
  readyRelative: string
  exitRelative: string
  tokenRelative: string
  markerRelative: string
  bootstrapDirRelative: string
  launchesDirRelative: string
}

function assertProfileName(value: unknown, kind: string): string {
  if (typeof value !== 'string' || value.length === 0 || !PROFILE_NAME_PATTERN.test(value)) {
    throw new TestbedError('invalid_argument', `Android ${kind} profile name is invalid`)
  }
  return value
}

/** Validates Android profile options and computes its device-side paths. */
export function resolveAndroidProfilePaths(options: AndroidProfileOptions | undefined): AndroidProfilePaths {
  if (options === undefined) {
    return pathsFor('ephemeral', `ephemeral-${randomBytes(8).toString('hex')}`)
  }
  const candidate: unknown = options
  if (!isObject(candidate)) {
    throw new TestbedError('invalid_argument', 'Android profile must be an object')
  }
  if (candidate.mode === 'ephemeral') {
    return pathsFor('ephemeral', `ephemeral-${randomBytes(8).toString('hex')}`)
  }
  if (candidate.mode === 'named') {
    const id = assertProfileName(candidate.name, 'named')
    return pathsFor('named', id)
  }
  throw new TestbedError('invalid_argument', 'Android profile mode must be "ephemeral" or "named"')
}

function pathsFor(mode: 'ephemeral' | 'named', id: string): AndroidProfilePaths {
  const rootRelative = `bilimusic-testbed/profiles/${id}`
  const runRelative = `${rootRelative}/run`
  return {
    mode,
    id,
    rootRelative,
    runRelative,
    readyRelative: `${runRelative}/ready.json`,
    exitRelative: `${runRelative}/exit.json`,
    tokenRelative: `${runRelative}/control.token`,
    markerRelative: `${rootRelative}/marker.json`,
    bootstrapDirRelative: `${runRelative}/bootstrap`,
    launchesDirRelative: `${runRelative}/launches`
  }
}

function assertLaunchId(launchId: string): string {
  if (!LAUNCH_ID_PATTERN.test(launchId)) {
    throw new TestbedError('invalid_argument', 'Android launchId must be a 32-character lowercase hex string')
  }
  return launchId
}

/** Device-side bootstrap file for one launch request. */
export function bootstrapFileRelative(profile: AndroidProfilePaths, launchId: string): string {
  return `${profile.bootstrapDirRelative}/${assertLaunchId(launchId)}.json`
}

/** Device-side per-request launch failure record path. */
export function launchFailureFileRelative(profile: AndroidProfilePaths, launchId: string): string {
  return `${profile.launchesDirRelative}/${assertLaunchId(launchId)}.json`
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new TestbedError('protocol_error', `${label} is not valid JSON`)
  }
  if (!isObject(parsed)) {
    throw new TestbedError('protocol_error', `${label} must be a JSON object`)
  }
  if (parsed.contract !== TESTBED_CONTRACT) {
    throw new TestbedError('contract_mismatch', `${label} uses an unsupported contract`)
  }
  return parsed
}

function parseRecordTime(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TestbedError('protocol_error', `${label} has an invalid at timestamp`)
  }
  return value
}

/** Parses and validates an exit record read from `run/exit.json`. */
export function parseExitRecord(text: string): ExitRecord {
  const parsed = parseJsonObject(text, 'testbed exit record')
  if (typeof parsed.instanceId !== 'string' || parsed.instanceId.length === 0) {
    throw new TestbedError('protocol_error', 'testbed exit record is missing instanceId')
  }
  if (parsed.launchId !== undefined && (typeof parsed.launchId !== 'string' || parsed.launchId.length === 0)) {
    throw new TestbedError('protocol_error', 'testbed exit record has an invalid launchId')
  }
  if (typeof parsed.code !== 'number' || !Number.isInteger(parsed.code) || parsed.code < 0 || parsed.code > 125) {
    throw new TestbedError('protocol_error', 'testbed exit record has an invalid code')
  }
  if (typeof parsed.reason !== 'string' || parsed.reason.length === 0) {
    throw new TestbedError('protocol_error', 'testbed exit record has an invalid reason')
  }
  parseRecordTime(parsed.at, 'testbed exit record')
  return parsed as unknown as ExitRecord
}

/**
 * Returns whether an exit record belongs to the caller's instance. Records
 * without a matching identity belong to another launch or owner and must be
 * ignored rather than attributed to this task.
 */
export function exitRecordOwnedBy(
  record: ExitRecord,
  instanceId: string | undefined,
  launchId: string | undefined
): boolean {
  if (instanceId !== undefined && record.instanceId !== instanceId) return false
  if (launchId !== undefined) return record.launchId === launchId
  // A legacy owner that did not report launchId must not adopt a record written
  // by a launch-aware owner.
  return record.launchId === undefined
}

/** Parses and validates a per-request launch failure record. */
export function parseLaunchFailureRecord(text: string, expectedLaunchId: string): LaunchFailureRecord {
  const parsed = parseJsonObject(text, 'testbed launch failure record')
  if (parsed.launchId !== expectedLaunchId) {
    throw new TestbedError('protocol_error', 'testbed launch failure record does not match this launch request')
  }
  if (parsed.ok !== false) {
    throw new TestbedError('protocol_error', 'testbed launch failure record must report ok false')
  }
  if (typeof parsed.code !== 'number' || !Number.isInteger(parsed.code) || parsed.code < 0 || parsed.code > 125) {
    throw new TestbedError('protocol_error', 'testbed launch failure record has an invalid code')
  }
  if (typeof parsed.reason !== 'string' || !(LAUNCH_FAILURE_REASONS as readonly string[]).includes(parsed.reason)) {
    throw new TestbedError('protocol_error', 'testbed launch failure record has an invalid reason')
  }
  parseRecordTime(parsed.at, 'testbed launch failure record')
  return parsed as unknown as LaunchFailureRecord
}

/** Parses and validates a profile ownership marker read from `marker.json`. */
export function parseProfileMarker(text: string): AndroidProfileMarker {
  const parsed = parseJsonObject(text, 'testbed profile marker')
  for (const field of ['profileId', 'applicationId', 'mode', 'createdAt'] as const) {
    if (typeof parsed[field] !== 'string' || parsed[field].length === 0) {
      throw new TestbedError('protocol_error', `testbed profile marker has an invalid ${field}`)
    }
  }
  return parsed as unknown as AndroidProfileMarker
}

/** Returns whether a profile marker belongs to this task's profile and package. */
export function profileMarkerMatches(
  marker: AndroidProfileMarker,
  profile: AndroidProfilePaths,
  packageName: string
): boolean {
  return marker.profileId === profile.id && marker.mode === profile.mode && marker.applicationId === packageName
}
