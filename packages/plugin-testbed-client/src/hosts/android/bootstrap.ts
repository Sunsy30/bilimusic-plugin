import {TESTBED_CONTRACT} from '../../contract.js'
import {TestbedError} from '../../errors.js'

const BOOTSTRAP_EXTRA = 'bilimusic.plugin.testbed.bootstrap'
const DEFAULT_IDLE_TIMEOUT_MS = 60_000

/** Bootstrap payload passed to the Android testbed entrypoint. */
export interface AndroidBootstrap {
  contract: string
  profile: string
  offline: true
  cdp: boolean
  idleTimeoutMs: number
}

/** Validates and normalizes Android bootstrap options. */
export function buildAndroidBootstrap(
  profileId: string,
  options: {cdp?: boolean; idleTimeoutMs?: number}
): AndroidBootstrap {
  const cdp = options.cdp ?? true
  if (typeof cdp !== 'boolean') {
    throw new TestbedError('invalid_argument', 'Android cdp option must be a boolean')
  }
  const idleTimeoutMs = options.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS
  if (typeof idleTimeoutMs !== 'number' || !Number.isInteger(idleTimeoutMs) || idleTimeoutMs <= 0) {
    throw new TestbedError('invalid_argument', 'Android idleTimeoutMs must be a positive integer')
  }
  return {
    contract: TESTBED_CONTRACT,
    profile: `profiles/${profileId}`,
    offline: true,
    cdp,
    idleTimeoutMs
  }
}

/** Resolves the activity component for a package, with a deterministic fallback. */
export async function resolveLaunchComponent(
  runShell: (command: string) => Promise<{stdout: string; exitCode: number}>,
  packageName: string
): Promise<string> {
  const result = await runShell(
    `cmd package resolve-activity --brief -c android.intent.category.LAUNCHER ${packageName}`
  )
  if (result.exitCode === 0) {
    const lines = result.stdout
      .split(/\r?\n/u)
      .map(line => line.trim())
      .filter(line => line.includes('/') && !line.includes(' '))
    const match = lines.find(line => line.startsWith(`${packageName}/`))
    if (match !== undefined) return match
  }
  return `${packageName}/.MainActivity`
}

/** Builds the `am start` command carrying the bootstrap intent extra. */
export function buildLaunchCommand(component: string, bootstrap: AndroidBootstrap): string {
  return `am start -n ${component} --es ${BOOTSTRAP_EXTRA} '${JSON.stringify(bootstrap).replaceAll("'", "'\\''")}'`
}

function hasErrorLine(output: string): boolean {
  return output.split(/\r?\n/u).some(line => line.trimStart().startsWith('Error:'))
}

/** Classifies an `am start` result as success or launch failure. */
export function assertLaunchSucceeded(result: {stdout: string; stderr: string; exitCode: number}): void {
  const output = `${result.stdout}\n${result.stderr}`
  if (result.exitCode !== 0 || hasErrorLine(output) || /Exception|Unable to find|does not exist/u.test(output)) {
    throw new TestbedError('launch_failed', 'Android testbed activity could not be launched', {
      details: {exitCode: result.exitCode}
    })
  }
}
