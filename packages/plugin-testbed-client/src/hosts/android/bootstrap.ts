import {TESTBED_CONTRACT} from '../../contract.js'
import {TestbedError} from '../../errors.js'
import {shellQuote} from './adb.js'

const LAUNCH_ID_EXTRA = 'bilimusic.plugin.testbed.launchId'
const DEFAULT_IDLE_TIMEOUT_MS = 60_000
const ACTIVITY_SEGMENT_PATTERN = /^[A-Za-z_$][A-Za-z0-9_$]*$/u

/** Bootstrap payload written to `<profile>/run/bootstrap/<launchId>.json`. */
export interface AndroidBootstrap {
  contract: string
  launchId: string
  profile: string
  offline: true
  cdp: boolean
  idleTimeoutMs: number
  createdAt: string
}

/** Normalized bootstrap options independent of a launch request. */
export interface AndroidBootstrapOptions {
  cdp: boolean
  idleTimeoutMs: number
}

/** Validates and normalizes Android bootstrap options. */
export function normalizeAndroidBootstrapOptions(options: {
  cdp?: boolean
  idleTimeoutMs?: number
}): AndroidBootstrapOptions {
  const cdp = options.cdp ?? true
  if (typeof cdp !== 'boolean') {
    throw new TestbedError('invalid_argument', 'Android cdp option must be a boolean')
  }
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  if (typeof idleTimeoutMs !== 'number' || !Number.isInteger(idleTimeoutMs) || idleTimeoutMs <= 0) {
    throw new TestbedError('invalid_argument', 'Android idleTimeoutMs must be a positive integer')
  }
  return {cdp, idleTimeoutMs}
}

/** Builds the one-time bootstrap payload for one launch request. */
export function buildAndroidBootstrap(
  profileId: string,
  options: AndroidBootstrapOptions & {launchId: string; createdAt: string}
): AndroidBootstrap {
  return {
    contract: TESTBED_CONTRACT,
    launchId: options.launchId,
    profile: `profiles/${profileId}`,
    offline: true,
    cdp: options.cdp,
    idleTimeoutMs: options.idleTimeoutMs,
    createdAt: options.createdAt
  }
}

function isValidActivityClass(value: string): boolean {
  return value.length > 0 && value.split('.').every(segment => ACTIVITY_SEGMENT_PATTERN.test(segment))
}

function parseLaunchComponent(output: string, packageName: string): string | undefined {
  const prefix = `${packageName}/`
  const matches = new Set<string>()
  for (const rawLine of output.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line.startsWith(prefix)) continue
    const activity = line.slice(prefix.length)
    const normalized = activity.startsWith('.') ? activity.slice(1) : activity
    if (isValidActivityClass(normalized)) matches.add(line)
  }
  if (matches.size !== 1) return undefined
  return [...matches][0]
}

/**
 * Resolves the launchable activity component for an installed Android testbed
 * package. The activity class belongs to the Gradle namespace and must not be
 * assumed to share the versioned applicationId prefix.
 */
export async function resolveLaunchComponent(
  runShell: (command: string) => Promise<{stdout: string; exitCode: number}>,
  packageName: string
): Promise<string> {
  const command = `cmd package resolve-activity --brief -a android.intent.action.MAIN -c android.intent.category.LAUNCHER ${packageName}`
  const result = await runShell(command)
  const component = result.exitCode === 0 ? parseLaunchComponent(result.stdout, packageName) : undefined
  if (component === undefined) {
    throw new TestbedError(
      'launch_failed',
      `Android testbed launchable activity could not be resolved for ${packageName}; verify the APK declares a MAIN/LAUNCHER activity and that '${command}' prints one '<package>/<activity>' component`,
      {
        details: {
          diagnostic: 'resolve_activity_failed',
          package: packageName,
          exitCode: result.exitCode
        }
      }
    )
  }
  return component
}

/** Builds the `am start` command that only wakes the app with the one-time launchId. */
export function buildLaunchCommand(component: string, launchId: string): string {
  return `am start -W -n ${component} --es ${LAUNCH_ID_EXTRA} ${shellQuote(launchId)}`
}

function hasErrorLine(output: string): boolean {
  return output.split(/\r?\n/u).some(line => line.trimStart().startsWith('Error:'))
}

/** Classifies an `am start` result as success or launch failure. */
export function assertLaunchSucceeded(result: {stdout: string; stderr: string; exitCode: number}): void {
  const output = `${result.stdout}\n${result.stderr}`
  if (result.exitCode !== 0 || hasErrorLine(output) || /Exception|Unable to find|does not exist/u.test(output)) {
    throw new TestbedError(
      'launch_failed',
      'Android testbed activity could not be launched; verify the resolved launcher component accepts the testbed launch intent',
      {
        details: {diagnostic: 'am_start_failed', exitCode: result.exitCode}
      }
    )
  }
}
