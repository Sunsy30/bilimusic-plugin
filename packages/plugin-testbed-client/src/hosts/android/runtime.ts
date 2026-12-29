import {execFile, spawn} from 'node:child_process'
import net from 'node:net'
import type {ChildProcess} from 'node:child_process'

/** Result of one external command invocation. */
export interface CommandResult {
  stdout: string
  stderr: string
  exitCode: number
}

/** Handler returned by the injectable emulator process spawner. */
export interface EmulatorHandle {
  /** Emulator process id when available. */
  pid?: number
  /** Stop the emulator process directly (used after `adb emu kill` fallback). */
  stop(): Promise<void>
}

/** Injectable command, emulator, clock and port operations for Android orchestration. */
export interface AndroidRuntime {
  run(command: string, args: readonly string[], timeoutMs?: number): Promise<CommandResult>
  spawnEmulator(command: string, args: readonly string[]): Promise<EmulatorHandle>
  sleep(milliseconds: number): Promise<void>
  now(): number
  freeLocalPort(): Promise<number>
}

function runExecutable(command: string, args: readonly string[], timeoutMs: number): Promise<CommandResult> {
  return new Promise<CommandResult>((resolve, reject) => {
    let settled = false
    const finish = (error: Error | undefined, result?: CommandResult): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined) reject(error)
      else resolve(result ?? {stdout: '', stderr: '', exitCode: 1})
    }
    const child = execFile(
      command,
      [...args],
      {encoding: 'utf8', windowsHide: true, maxBuffer: 4 * 1024 * 1024},
      (error, stdout, stderr) => {
        if (error === null) {
          finish(undefined, {stdout, stderr, exitCode: 0})
          return
        }
        const code = (error as NodeJS.ErrnoException).code
        if (typeof code === 'string' && !/^\d+$/u.test(code)) {
          finish(error)
          return
        }
        const exitCode = typeof error.code === 'number' ? error.code : 1
        finish(undefined, {stdout, stderr, exitCode})
      }
    )
    const timer = setTimeout(() => {
      child.kill()
      finish(new Error('command timed out'))
    }, timeoutMs)
  })
}

function spawnEmulatorProcess(command: string, args: readonly string[]): Promise<EmulatorHandle> {
  return new Promise<EmulatorHandle>((resolve, reject) => {
    let child: ChildProcess
    try {
      child = spawn(command, [...args], {stdio: 'ignore', windowsHide: true})
    } catch {
      reject(new Error('emulator spawn failed'))
      return
    }
    child.once('error', () => reject(new Error('emulator spawn failed')))
    child.once('spawn', () => {
      resolve({
        ...(child.pid === undefined ? {} : {pid: child.pid}),
        stop(): Promise<void> {
          if (child.exitCode === null) {
            try {
              child.kill('SIGKILL')
            } catch {
              // The emulator process may already be gone.
            }
          }
          return Promise.resolve()
        }
      })
    })
  })
}

function allocateFreePort(): Promise<number> {
  return new Promise<number>((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      const port = typeof address === 'object' && address !== null ? address.port : 0
      server.close(() => {
        if (port > 0) resolve(port)
        else reject(new Error('failed to allocate local port'))
      })
    })
  })
}

/** Creates the default runtime backed by child_process, timers and loopback sockets. */
export function defaultAndroidRuntime(): AndroidRuntime {
  return {
    run: (command, args, timeoutMs = 10_000) => runExecutable(command, args, timeoutMs),
    spawnEmulator: spawnEmulatorProcess,
    sleep: milliseconds =>
      new Promise(resolve => {
        setTimeout(resolve, milliseconds)
      }),
    now: () => Date.now(),
    freeLocalPort: allocateFreePort
  }
}
