import {randomBytes} from 'node:crypto'
import type {ExitRecord} from '../../contract.js'
import {TESTBED_CONTRACT} from '../../contract.js'
import type {AndroidProfileOptions} from '../../environment.js'
import {TestbedError} from '../../errors.js'

const PROFILE_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/u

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
    tokenRelative: `${runRelative}/control.token`
  }
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Parses and validates an exit record read from `run/exit.json`. */
export function parseExitRecord(text: string, instanceId?: string): ExitRecord {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new TestbedError('protocol_error', 'testbed exit record is not valid JSON')
  }
  if (!isObject(parsed)) {
    throw new TestbedError('protocol_error', 'testbed exit record must be a JSON object')
  }
  if (parsed.contract !== TESTBED_CONTRACT) {
    throw new TestbedError('contract_mismatch', 'testbed exit record uses an unsupported contract')
  }
  if (typeof parsed.instanceId !== 'string' || parsed.instanceId.length === 0) {
    throw new TestbedError('protocol_error', 'testbed exit record is missing instanceId')
  }
  if (instanceId !== undefined && parsed.instanceId !== instanceId) {
    throw new TestbedError('protocol_error', 'testbed exit record does not match the connected instance')
  }
  if (typeof parsed.code !== 'number' || !Number.isInteger(parsed.code) || parsed.code < 0 || parsed.code > 125) {
    throw new TestbedError('protocol_error', 'testbed exit record has an invalid code')
  }
  if (typeof parsed.reason !== 'string' || parsed.reason.length === 0) {
    throw new TestbedError('protocol_error', 'testbed exit record has an invalid reason')
  }
  if (typeof parsed.at !== 'string' || parsed.at.length === 0) {
    throw new TestbedError('protocol_error', 'testbed exit record has an invalid at timestamp')
  }
  return parsed as unknown as ExitRecord
}
