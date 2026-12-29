import {spawn} from 'node:child_process'
import type {ChildProcess} from 'node:child_process'
import {mkdtemp, readFile, rm, stat} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join, resolve} from 'node:path'
import {TESTBED_CONTRACT} from './contract.js'
import type {ReadyRecord} from './contract.js'
import {TestbedError} from './errors.js'
import {parseReadyRecord} from './ready.js'
import type {TestbedEnv, TestbedLaunchSpec} from './types.js'

const POLL_INTERVAL_MS = 25
const EXIT_WAIT_MS = 5000
const TASKKILL_TIMEOUT_MS = 5000

/** Running testbed process launched by the client. */
export interface SpawnedTestbed {
  /** Validated ready record published by the process. */
  record: ReadyRecord
  /** Process id of the launched executable. */
  pid: number
  /** Temporary workspace containing the profile and ready file. */
  tempDir: string
  /** Ready file path passed to the process. */
  readyFile: string
  /** Wait for the process to exit; resolves false on timeout. */
  waitForExit(timeoutMs: number): Promise<boolean>
  /** Observed process exit code, or null while running or after a signal. */
  exitCode(): number | null
  /** Force-stop the process tree and remove the temporary workspace. */
  terminate(): Promise<void>
}

function delay(milliseconds: number): Promise<void> {
  return new Promise(resolve => {
    setTimeout(resolve, milliseconds)
  })
}

function launchSpec(env: TestbedEnv): TestbedLaunchSpec {
  if (env.testbed === undefined) {
    throw new TestbedError(
      'testbed_unavailable',
      'no testbed endpoint is available and env.testbed is not configured (host-testbed pin is pending D-38)'
    )
  }
  if (typeof env.testbed === 'string') {
    if (env.testbed.length === 0) {
      throw new TestbedError('invalid_argument', 'env.testbed must not be empty')
    }
    return {command: env.testbed}
  }
  if (env.testbed.command.length === 0) {
    throw new TestbedError('invalid_argument', 'env.testbed.command must not be empty')
  }
  return env.testbed
}

async function assertLaunchable(command: string): Promise<void> {
  try {
    const info = await stat(command)
    if (info.isDirectory()) {
      throw new TestbedError(
        'testbed_unavailable',
        'env.testbed must point to a built testbed executable; source builds and pinned downloads are not implemented yet (D-38)'
      )
    }
  } catch (error) {
    if (error instanceof TestbedError) throw error
    // Let spawn report a missing executable as spawn_failed.
  }
}

function buildEnvironment(env: TestbedEnv, readyFile: string): NodeJS.ProcessEnv {
  const childEnv: NodeJS.ProcessEnv = {...process.env}
  for (const key of [
    'BILIMUSIC_PLUGIN_TESTBED',
    'BILIMUSIC_PLUGIN_TESTBED_DATA_DIR',
    'BILIMUSIC_PLUGIN_TESTBED_CONTRACT',
    'BILIMUSIC_PLUGIN_TESTBED_OFFLINE',
    'BILIMUSIC_PLUGIN_TESTBED_PARENT_PID',
    'BILIMUSIC_PLUGIN_TESTBED_READY_FILE'
  ]) {
    delete childEnv[key]
  }
  childEnv.BILIMUSIC_PLUGIN_TESTBED_CONTRACT = TESTBED_CONTRACT
  childEnv.BILIMUSIC_PLUGIN_TESTBED_READY_FILE = readyFile
  childEnv.BILIMUSIC_PLUGIN_TESTBED_PARENT_PID = String(process.pid)
  if (env.offline === true) childEnv.BILIMUSIC_PLUGIN_TESTBED_OFFLINE = '1'
  return childEnv
}

function taskkillPath(): string {
  const root = process.env.SystemRoot ?? process.env.windir ?? 'C:\\Windows'
  return join(root, 'System32', 'taskkill.exe')
}

function runTaskkill(pid: number): Promise<void> {
  return new Promise(resolve => {
    let settled = false
    const finish = (): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve()
    }
    const killer = spawn(taskkillPath(), ['/pid', String(pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true
    })
    const timer = setTimeout(() => {
      killer.kill()
      finish()
    }, TASKKILL_TIMEOUT_MS)
    killer.once('error', finish)
    killer.once('close', finish)
  })
}

async function removeTempDirectory(tempDir: string): Promise<void> {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      await rm(tempDir, {recursive: true, force: true, maxRetries: 3, retryDelay: 50})
      return
    } catch {
      await delay(50 * (attempt + 1))
    }
  }
}

async function waitForReadyRecord(
  readyFile: string,
  child: ChildProcess,
  isExited: () => boolean,
  spawnError: () => Error | undefined,
  timeoutMs: number
): Promise<ReadyRecord> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const launchError = spawnError()
    if (launchError !== undefined) {
      throw new TestbedError('spawn_failed', 'unable to launch the testbed executable')
    }
    try {
      const text = await readFile(readyFile, 'utf8')
      return parseReadyRecord(text)
    } catch (error) {
      if (error instanceof TestbedError) throw error
    }
    if (isExited()) {
      const code = child.exitCode
      throw new TestbedError(
        'spawn_failed',
        'testbed process exited before publishing a ready record',
        code === null ? {} : {details: {exitCode: code}}
      )
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      throw new TestbedError('ready_timeout', 'timed out waiting for the testbed ready record')
    }
    await delay(Math.min(POLL_INTERVAL_MS, remaining))
  }
}

/** Starts a testbed executable and waits for its ready record. */
export async function spawnTestbed(env: TestbedEnv, readyTimeoutMs: number): Promise<SpawnedTestbed> {
  const spec = launchSpec(env)
  await assertLaunchable(spec.command)
  const tempDir = await mkdtemp(join(tmpdir(), 'bilimusic-testbed-'))
  const configuredDataDir = env.dataDir !== undefined && env.dataDir.length > 0 ? resolve(env.dataDir) : undefined
  const profileDir = configuredDataDir ?? join(tempDir, 'profile')
  const readyFile = join(tempDir, 'ready.json')
  let child: ChildProcess
  try {
    child = spawn(spec.command, [...(spec.args ?? []), '--profile', profileDir], {
      cwd: process.cwd(),
      env: buildEnvironment(env, readyFile),
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      detached: process.platform !== 'win32'
    })
  } catch {
    await removeTempDirectory(tempDir)
    throw new TestbedError('spawn_failed', 'unable to launch the testbed executable')
  }
  child.stdout?.resume()
  child.stderr?.resume()
  let exited = false
  let launchError: Error | undefined
  child.once('exit', () => {
    exited = true
  })
  child.once('error', error => {
    launchError = error
    exited = true
  })
  const pid = child.pid
  if (pid === undefined) {
    await removeTempDirectory(tempDir)
    throw new TestbedError('spawn_failed', 'testbed process did not start')
  }
  let record: ReadyRecord
  try {
    record = await waitForReadyRecord(
      readyFile,
      child,
      () => exited,
      () => launchError,
      readyTimeoutMs
    )
  } catch (error) {
    await killChildTree(
      child,
      pid,
      () => exited,
      () => {
        exited = true
      }
    )
    await removeTempDirectory(tempDir)
    throw error
  }
  let terminating: Promise<void> | undefined
  const waitForExit = (timeoutMs: number): Promise<boolean> => {
    if (exited) return Promise.resolve(true)
    return new Promise(resolve => {
      let settled = false
      const finish = (value: boolean): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        child.off('exit', onExit)
        resolve(value)
      }
      const onExit = (): void => finish(true)
      const timer = setTimeout(() => finish(exited), timeoutMs)
      child.once('exit', onExit)
      if (exited) finish(true)
    })
  }
  const terminate = (): Promise<void> => {
    terminating ??= (async () => {
      await killChildTree(
        child,
        pid,
        () => exited,
        () => {
          exited = true
        }
      )
      await removeTempDirectory(tempDir)
    })()
    return terminating
  }
  return {
    record,
    pid,
    tempDir,
    readyFile,
    waitForExit,
    exitCode: () => child.exitCode,
    terminate
  }
}

function safeKill(child: ChildProcess, signal?: NodeJS.Signals): void {
  try {
    if (signal === undefined) child.kill()
    else child.kill(signal)
  } catch {
    // The process may already be gone.
  }
}

async function killWindowsTree(child: ChildProcess, pid: number, isExited: () => boolean): Promise<void> {
  await runTaskkill(pid)
  if (!isExited()) safeKill(child)
}

function killPosixTree(child: ChildProcess, pid: number): void {
  try {
    process.kill(-pid, 'SIGKILL')
  } catch {
    safeKill(child, 'SIGKILL')
  }
}

function waitForChildExit(child: ChildProcess, isExited: () => boolean): Promise<void> {
  return new Promise<void>(resolve => {
    if (isExited()) {
      resolve()
      return
    }
    const finish = (): void => {
      clearTimeout(timer)
      child.off('exit', finish)
      resolve()
    }
    const timer = setTimeout(finish, EXIT_WAIT_MS)
    child.once('exit', finish)
    if (isExited()) finish()
  })
}

async function killChildTree(
  child: ChildProcess,
  pid: number,
  isExited: () => boolean,
  markExited: () => void
): Promise<void> {
  if (isExited()) return
  if (process.platform === 'win32') await killWindowsTree(child, pid, isExited)
  else killPosixTree(child, pid)
  await waitForChildExit(child, isExited)
  if (isExited()) return
  safeKill(child, 'SIGKILL')
  markExited()
}
