import {resolveDirectCdp} from '../cdp/cdp.js'
import type {CdpConfig} from '../cdp/types.js'
import {validateHelloEnvironment} from '../connection.js'
import type {HelloMessage} from '../contract.js'
import {resolveEndpoint} from '../endpoint.js'
import type {LocalE2eEnvironment} from '../environment.js'
import {readTokenFile} from '../ready.js'
import type {Session} from '../session.js'
import {spawnTestbed} from '../spawn.js'
import type {SpawnedTestbed} from '../spawn.js'
import type {TestbedCloseResult} from '../types.js'
import type {HostAdapter, HostPrepareContext, HostRuntime} from './types.js'

const LOCAL_CDP_TIMEOUT_MS = 10_000

function effectiveWs(
  endpoint: Awaited<ReturnType<typeof resolveEndpoint>>,
  spawned: SpawnedTestbed | undefined
): string {
  const ws = spawned?.record.ws ?? endpoint.ws
  if (ws === undefined) throw new Error('local testbed endpoint is not resolved')
  return ws
}

function createLocalRuntime(
  env: LocalE2eEnvironment,
  endpoint: Awaited<ReturnType<typeof resolveEndpoint>>,
  spawned: SpawnedTestbed | undefined
): HostRuntime {
  const ws = effectiveWs(endpoint, spawned)
  const runtime: HostRuntime = {
    kind: 'local',
    owned: spawned !== undefined,
    ws,
    async readToken(): Promise<string | undefined> {
      const tokenFile = spawned?.record.tokenFile ?? endpoint.tokenFile
      return tokenFile === undefined ? undefined : readTokenFile(tokenFile)
    },
    validateHello(hello: HelloMessage): void {
      validateHelloEnvironment(hello, env)
    },
    resolveCdp(hello: HelloMessage): Promise<CdpConfig> {
      return resolveDirectCdp(hello, LOCAL_CDP_TIMEOUT_MS)
    },
    async dispose(): Promise<void> {
      await spawned?.terminate()
    }
  }
  if (spawned !== undefined) {
    runtime.closeOwned = async (sessions: readonly Session[]): Promise<TestbedCloseResult> => {
      let requestedShutdown = false
      for (const session of sessions) {
        if (session.isClosed) continue
        try {
          await session.shutdown(0)
          requestedShutdown = true
        } catch {
          // Fall through to force cleanup below.
        }
      }
      const exited = requestedShutdown ? await spawned.waitForExit(2000) : false
      const code = exited ? spawned.exitCode() : null
      await spawned.terminate()
      if (code === null) return {observed: 'process'}
      return {observed: 'process', code}
    }
  }
  return runtime
}

/** Host adapter for locally attached or spawned testbeds. */
export class LocalHostAdapter implements HostAdapter {
  readonly kind = 'local' as const

  async prepare(context: HostPrepareContext): Promise<HostRuntime> {
    const env = context.env as LocalE2eEnvironment
    let endpoint = await resolveEndpoint(env, context.endpoint)
    let spawned: SpawnedTestbed | undefined
    if (endpoint.mode === 'spawn') {
      spawned = await spawnTestbed(env, context.readyTimeoutMs)
      endpoint = {
        mode: 'attach',
        ws: spawned.record.ws,
        tokenFile: spawned.record.tokenFile,
        readyFile: spawned.readyFile,
        record: spawned.record
      }
    }
    return createLocalRuntime(env, endpoint, spawned)
  }
}

/** Default local host adapter instance. */
export const localHostAdapter: HostAdapter = new LocalHostAdapter()
