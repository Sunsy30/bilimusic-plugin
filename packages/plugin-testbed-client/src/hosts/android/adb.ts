import path from 'node:path'
import {TestbedError} from '../../errors.js'
import type {AndroidRuntime, CommandResult} from './runtime.js'

/** Resolved adb executable path. */
export interface AdbTool {
  readonly executable: string
  readonly runtime: AndroidRuntime
}

/** Formats a remote shell argument using POSIX single-quote escaping. */
export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", "'\\''")}'`
}

/** Resolves the adb executable from config, Android SDK roots or PATH. */
export function resolveAdbExecutable(configured: string | undefined, env: NodeJS.ProcessEnv = process.env): string {
  if (configured !== undefined) {
    if (configured.trim().length === 0) {
      throw new TestbedError('invalid_argument', 'Android adb path must not be empty')
    }
    return configured
  }
  const suffix = process.platform === 'win32' ? 'adb.exe' : 'adb'
  for (const root of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT]) {
    if (typeof root === 'string' && root.trim().length > 0) {
      return path.join(root, 'platform-tools', suffix)
    }
  }
  return 'adb'
}

/** Resolves the emulator executable from Android SDK roots or PATH. */
export function resolveEmulatorExecutable(env: NodeJS.ProcessEnv = process.env): string {
  const suffix = process.platform === 'win32' ? 'emulator.exe' : 'emulator'
  for (const root of [env.ANDROID_HOME, env.ANDROID_SDK_ROOT]) {
    if (typeof root === 'string' && root.trim().length > 0) {
      return path.join(root, 'emulator', suffix)
    }
  }
  return 'emulator'
}

/** Runs an adb command and maps launch failures to `adb_unavailable`. */
export async function runAdb(
  adb: AdbTool,
  args: readonly string[],
  options: {timeoutMs?: number; serial?: string} = {}
): Promise<CommandResult> {
  const fullArgs = options.serial === undefined ? [...args] : ['-s', options.serial, ...args]
  try {
    return await adb.runtime.run(adb.executable, fullArgs, options.timeoutMs)
  } catch (error) {
    throw new TestbedError('adb_unavailable', 'adb could not be executed', {
      ...(error instanceof Error ? {cause: error} : {})
    })
  }
}

/** Runs a device shell command for a selected serial. */
export async function runAdbShell(
  adb: AdbTool,
  serial: string,
  command: string,
  timeoutMs = 10_000
): Promise<CommandResult> {
  return runAdb(adb, ['shell', command], {serial, timeoutMs})
}

/** Reads an app-private file relative to the package data directory via `run-as`. */
export async function readRunAsFile(
  adb: AdbTool,
  serial: string,
  packageName: string,
  relativePath: string
): Promise<string | undefined> {
  const result = await runAdbShell(adb, serial, `run-as ${packageName} cat ${relativePath}`)
  if (result.exitCode !== 0) return undefined
  return result.stdout
}

/** Atomically writes an app-private file relative to the package data directory via `run-as`. */
export async function writeRunAsFile(
  adb: AdbTool,
  serial: string,
  packageName: string,
  relativePath: string,
  content: string
): Promise<void> {
  const directory = relativePath.includes('/') ? relativePath.slice(0, relativePath.lastIndexOf('/')) : '.'
  const encoded = Buffer.from(content, 'utf8').toString('base64')
  const temporaryPath = `${relativePath}.tmp`
  const script = `umask 077 && mkdir -p ${shellQuote(directory)} && printf %s ${shellQuote(encoded)} | base64 -d > ${shellQuote(temporaryPath)} && mv ${shellQuote(temporaryPath)} ${shellQuote(relativePath)}`
  const result = await runAdbShell(adb, serial, `run-as ${packageName} sh -c ${shellQuote(script)}`)
  if (result.exitCode !== 0) {
    throw new TestbedError('launch_failed', 'adb could not write an Android testbed file', {
      details: {path: relativePath, exitCode: result.exitCode}
    })
  }
}

/** Removes an app-private path via `run-as`; callers only pass client-owned paths. */
export async function removeRunAsPath(
  adb: AdbTool,
  serial: string,
  packageName: string,
  relativePath: string
): Promise<boolean> {
  const result = await runAdbShell(adb, serial, `run-as ${packageName} rm -rf ${relativePath}`)
  return result.exitCode === 0
}
