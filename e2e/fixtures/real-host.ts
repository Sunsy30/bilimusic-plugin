import {basename} from 'node:path'
import {test as base} from 'vitest'
import {
  createTestbed,
  type CdpConnectOptions,
  type CdpSession,
  type CdpTarget,
  type HelloMessage,
  type Session,
  type Testbed
} from '../../packages/plugin-testbed-client/src/index.js'
import {ArtifactRecorder, type ScreenshotArtifact} from './artifacts.js'
import {TestbedSessionDriver, envPositiveInteger, envNonNegativeInteger} from './driver.js'
import {ProbePluginProject} from './plugin-project.js'

/** Environment variable selecting the local Windows testbed executable. */
export const TESTBED_BIN_ENV = 'BILIMUSIC_TESTBED_BIN'

/** Returns the configured real testbed executable path, if any. */
export function realTestbedBin(): string | undefined {
  const value = process.env[TESTBED_BIN_ENV]?.trim()
  return value === undefined || value.length === 0 ? undefined : value
}

/** Whether `BILIMUSIC_TESTBED_BIN` is configured. */
export function realHostConfigured(): boolean {
  return realTestbedBin() !== undefined
}

/** Per-test timeout/retry options for real-host scenarios. */
export function realHostTestOptions(): {timeout: number; retry: number} {
  return {
    timeout: envPositiveInteger('BILIMUSIC_E2E_TEST_TIMEOUT_MS', 120_000),
    retry: envNonNegativeInteger('BILIMUSIC_E2E_RETRIES', 0)
  }
}

/** Testbed context exposed to real-host specs. */
export interface RealHostContext {
  readonly artifacts: ArtifactRecorder
  readonly project: ProbePluginProject
  readonly testbed: Testbed
  readonly session: Session
  readonly driver: TestbedSessionDriver
  readonly hello: Readonly<HelloMessage>
  /** Connects frontend CDP and tracks the session for teardown. */
  openCdp(options?: CdpConnectOptions): Promise<CdpSession>
  /** Captures a real page screenshot into the artifact directory. */
  captureScreenshot(label: string): Promise<ScreenshotArtifact>
}

/** Fixtures provided by the real-host test API. */
export interface RealHostFixtures {
  e2eArtifacts: ArtifactRecorder
  pluginProject: ProbePluginProject
  realHost: RealHostContext
}

interface PageWithScreenshot {
  screenshot?: () => Promise<unknown>
}

function targetSummary(target: CdpTarget): Record<string, unknown> {
  return {
    id: target.id,
    ...(target.url === undefined ? {} : {url: target.url}),
    ...(target.title === undefined ? {} : {title: target.title}),
    ...(target.type === undefined ? {} : {type: target.type})
  }
}

function screenshotBytes(value: unknown): Uint8Array {
  if (typeof value === 'string') return Buffer.from(value, 'base64')
  if (value instanceof Uint8Array) return value
  throw new Error('CDP page screenshot() returned an unsupported value')
}

async function captureFromCdp(
  artifacts: ArtifactRecorder,
  cdp: CdpSession,
  label: string
): Promise<ScreenshotArtifact> {
  const page: unknown = cdp.page
  if (typeof page !== 'object' || page === null) {
    throw new Error('CDP page handle is not an object')
  }
  const screenshot = (page as PageWithScreenshot).screenshot
  if (typeof screenshot !== 'function') {
    throw new Error('CDP page handle does not expose screenshot()')
  }
  const bytes = screenshotBytes(await screenshot.call(page))
  return artifacts.recordScreenshot(label, bytes, {target: targetSummary(cdp.target)})
}

function supportsFrontendCdp(hello: Readonly<HelloMessage>): boolean {
  return hello.capabilities.frontendCdp === true && hello.frontend.kind === 'cdp'
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Skip callback shape used by capability gates. */
export type SkipTest = (note?: string) => never

/** Skips unless the host reports and supports plugin `eval`. */
export function requireEvalCapability(host: RealHostContext, skip: SkipTest): void {
  if (host.hello.capabilities.eval === true) return
  const reason =
    'requires host capability eval=true (host slices E1b/E2 and executable plugin runtime); minimal host does not execute plugin business code'
  host.artifacts.gap('plugin-business', reason, {
    capabilities: host.hello.capabilities,
    frontend: host.hello.frontend
  })
  host.artifacts.markSkipped()
  skip(reason)
}

/** Skips unless the host reports a CDP frontend. */
export function requireFrontendCdp(host: RealHostContext, skip: SkipTest): void {
  if (supportsFrontendCdp(host.hello)) return
  const reason = `requires frontend.kind=cdp and capabilities.frontendCdp=true (host reports kind=${JSON.stringify(host.hello.frontend.kind)}, frontendCdp=${String(host.hello.capabilities.frontendCdp)})`
  host.artifacts.gap('plugin-ui-cdp', reason, {
    capabilities: host.hello.capabilities,
    frontend: host.hello.frontend
  })
  host.artifacts.markSkipped()
  skip(reason)
}

async function captureFailureEvidence(
  hello: HelloMessage,
  captureScreenshot: (label: string) => Promise<ScreenshotArtifact>,
  artifacts: ArtifactRecorder
): Promise<void> {
  if (!supportsFrontendCdp(hello)) {
    artifacts.event('screenshot.unavailable', {
      label: 'failure',
      reason: 'frontend CDP is not reported by host hello'
    })
    return
  }
  try {
    await captureScreenshot('failure')
  } catch (error) {
    artifacts.event('screenshot.unavailable', {label: 'failure', reason: errorMessage(error)})
  }
}

/** Extended Vitest test with isolated plugin project and real testbed fixtures. */
export const test = base.extend<RealHostFixtures>({
  e2eArtifacts: async ({task}, use) => {
    const artifacts = await ArtifactRecorder.create({
      testName: task.name,
      testFile: task.file.name
    })
    await use(artifacts)
    if (task.result?.state === 'fail') artifacts.markFailed(task.result.errors ?? [])
    await artifacts.finish()
  },

  pluginProject: async ({e2eArtifacts}, use) => {
    const project = await ProbePluginProject.create()
    e2eArtifacts.event('fixture.pluginProject', {
      id: project.id,
      initialVersion: project.currentVersion
    })
    let disposeFailure: Error | undefined
    try {
      await use(project)
    } finally {
      try {
        await project.dispose()
        e2eArtifacts.event('fixture.pluginProject.cleanup', {removed: true})
      } catch (error) {
        disposeFailure = error instanceof Error ? error : new Error('plugin project cleanup failed')
        e2eArtifacts.markFailed([disposeFailure])
      }
    }
    if (disposeFailure !== undefined) throw disposeFailure
  },

  realHost: async ({e2eArtifacts, pluginProject, task}, use) => {
    const binary = realTestbedBin()
    if (binary === undefined) {
      throw new Error(`${TESTBED_BIN_ENV} is required for real-host E2E`)
    }
    const testbed = await createTestbed({
      env: {
        endpoint: 'spawn',
        testbed: {command: binary},
        offline: true
      },
      target: pluginProject.directory,
      root: pluginProject.root,
      readyTimeoutMs: envPositiveInteger('BILIMUSIC_E2E_READY_TIMEOUT_MS', 30_000),
      requestTimeoutMs: envPositiveInteger('BILIMUSIC_E2E_REQUEST_TIMEOUT_MS', 30_000),
      resolveTimeoutMs: envPositiveInteger('BILIMUSIC_E2E_RESOLVE_TIMEOUT_MS', 10_000)
    })
    const session = await testbed.openSession({reset: false})
    const hello = session.hello
    const driver = new TestbedSessionDriver(session, e2eArtifacts)
    e2eArtifacts.setHostInfo({
      contract: hello.contract,
      hostVersion: hello.hostVersion,
      platform: hello.platform ?? process.platform,
      capabilities: {...hello.capabilities},
      frontend: {kind: hello.frontend.kind, capabilities: hello.frontend.capabilities},
      executable: basename(binary)
    })

    const cdpSessions: CdpSession[] = []
    let activeCdp: CdpSession | undefined
    const openCdp = async (options?: CdpConnectOptions): Promise<CdpSession> => {
      const cdp = await testbed.cdp.connect(options)
      cdpSessions.push(cdp)
      activeCdp = cdp
      e2eArtifacts.event('cdp.connected', {target: targetSummary(cdp.target)})
      return cdp
    }
    const captureScreenshot = async (label: string): Promise<ScreenshotArtifact> => {
      const cdp = activeCdp ?? (await openCdp())
      return captureFromCdp(e2eArtifacts, cdp, label)
    }

    const host: RealHostContext = {
      artifacts: e2eArtifacts,
      project: pluginProject,
      testbed,
      session,
      driver,
      hello,
      openCdp,
      captureScreenshot
    }

    let closeResultObserved: {observed: string; code?: number; reason?: string} | undefined
    let closeFailure: unknown
    try {
      await use(host)
      if (task.result?.state === 'fail') await captureFailureEvidence(hello, captureScreenshot, e2eArtifacts)
    } finally {
      for (const cdp of [...cdpSessions].reverse()) {
        try {
          await cdp.close()
        } catch (error) {
          e2eArtifacts.event('cdp.close.error', {message: errorMessage(error)})
        }
      }
      try {
        closeResultObserved = await testbed.close()
        e2eArtifacts.event('testbed.close', closeResultObserved)
      } catch (error) {
        closeFailure = error
        e2eArtifacts.event('testbed.close.error', {message: errorMessage(error)})
      }
    }
    if (closeFailure !== undefined) {
      const error = closeFailure instanceof Error ? closeFailure : new Error('testbed close failed')
      e2eArtifacts.markFailed([error])
      throw error
    }
    if (closeResultObserved?.observed !== 'process' || closeResultObserved.code !== 0) {
      const error = new Error(`owned testbed did not exit cleanly: ${JSON.stringify(closeResultObserved ?? null)}`)
      e2eArtifacts.markFailed([error])
      throw error
    }
  }
})

export {expect} from 'vitest'
