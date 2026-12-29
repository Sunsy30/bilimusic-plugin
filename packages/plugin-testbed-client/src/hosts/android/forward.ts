import {TestbedError} from '../../errors.js'
import {runAdb} from './adb.js'
import type {AdbTool} from './adb.js'

const FORWARD_TIMEOUT_MS = 10_000

function parseForwardPort(stdout: string): number | undefined {
  const lines = stdout
    .split(/\r?\n/u)
    .map(line => line.trim())
    .filter(line => line.length > 0)
  for (let index = lines.length - 1; index >= 0; index -= 1) {
    const line = lines[index] as string
    if (!/^\d+$/u.test(line)) continue
    const port = Number(line)
    if (Number.isInteger(port) && port >= 1 && port <= 65535) return port
  }
  return undefined
}

/** Creates an adb forward bound to loopback and returns its local port. */
export async function createForward(
  adb: AdbTool,
  serial: string,
  remote: string
): Promise<{localPort: number; remove(): Promise<void>}> {
  let localPort: number | undefined
  const allocated = await runAdb(adb, ['forward', 'tcp:0', remote], {serial, timeoutMs: FORWARD_TIMEOUT_MS})
  if (allocated.exitCode === 0) localPort = parseForwardPort(allocated.stdout)
  if (localPort === undefined) {
    const candidate = await adb.runtime.freeLocalPort()
    const fallback = await runAdb(adb, ['forward', `tcp:${candidate}`, remote], {
      serial,
      timeoutMs: FORWARD_TIMEOUT_MS
    })
    if (fallback.exitCode !== 0) {
      throw new TestbedError('forward_failed', 'adb could not forward the Android testbed endpoint', {
        details: {remote}
      })
    }
    localPort = candidate
  }
  const port = localPort
  let removed = false
  return {
    localPort: port,
    async remove(): Promise<void> {
      if (removed) return
      removed = true
      const result = await runAdb(adb, ['forward', '--remove', `tcp:${port}`], {
        serial,
        timeoutMs: FORWARD_TIMEOUT_MS
      })
      if (result.exitCode !== 0) {
        throw new TestbedError('forward_failed', 'adb could not remove an Android port forward', {
          details: {localPort: port}
        })
      }
    }
  }
}

/** Rewrites the device-side ready WebSocket URL to the forwarded loopback port. */
export function rewriteForwardedWs(wsUrl: string, localPort: number): string {
  let parsed: URL
  try {
    parsed = new URL(wsUrl)
  } catch {
    throw new TestbedError('invalid_ready_file', 'testbed ready record ws is invalid')
  }
  const path = parsed.pathname.length > 0 ? parsed.pathname : '/session'
  return `ws://127.0.0.1:${localPort}${path}`
}
