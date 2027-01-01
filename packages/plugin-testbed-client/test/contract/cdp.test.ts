import {createRequire} from 'node:module'
import {mkdtemp, rm} from 'node:fs/promises'
import http from 'node:http'
import type {AddressInfo} from 'node:net'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {
  createTestbed,
  isTestbedError,
  TESTBED_CONTRACT,
  type CdpConfig,
  type CdpConnection,
  type CdpTarget,
  type HelloMessage,
  type TestbedError
} from '../../src/index.js'
import {
  connectCdp,
  connectWithPlaywright,
  resolveAndroidCdpConfig,
  resolveDirectCdp,
  selectCdpTarget
} from '../../src/cdp/cdp.js'
import {fetchCdpTargets} from '../../src/cdp/http.js'
import {AndroidHostAdapter} from '../../src/hosts/android/host.js'
import {createTestbedWithAdapters} from '../../src/testbed.js'
import {startStub, type StubHandler, type StubOptions} from '../helpers/stub-server.js'
import {createFakeAndroid} from '../helpers/fake-android.js'

const cleanups: Array<() => unknown> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    try {
      await cleanup()
    } catch {
      // Best-effort test cleanup.
    }
  }
})

const require = createRequire(import.meta.url)
const hasPlaywrightCore = (() => {
  try {
    require.resolve('playwright-core')
    return true
  } catch {
    return false
  }
})()

async function tempDir(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'testbed-cdp-test-'))
  cleanups.push(() => rm(dir, {recursive: true, force: true, maxRetries: 5, retryDelay: 50}))
  return dir
}

function expectSyncCode(fn: () => unknown, code: string): void {
  try {
    fn()
  } catch (error) {
    expect(isTestbedError(error)).toBe(true)
    if (!isTestbedError(error)) throw error
    expect(error.code).toBe(code)
    return
  }
  throw new Error(`expected TestbedError ${code}`)
}

function expectCode(promise: Promise<unknown>, code: string): Promise<TestbedError> {
  return promise.then(
    () => {
      throw new Error(`expected TestbedError ${code}`)
    },
    (error: unknown) => {
      expect(isTestbedError(error)).toBe(true)
      if (!isTestbedError(error)) throw error
      expect(error.code).toBe(code)
      return error
    }
  )
}

interface TestCdpServer {
  url: string
  port: number
  close(): Promise<void>
  setHandler(handler: (request: http.IncomingMessage, response: http.ServerResponse) => void): void
}

async function startCdpServer(targets: unknown = []): Promise<TestCdpServer> {
  let handler = (request: http.IncomingMessage, response: http.ServerResponse): void => {
    if (request.url !== '/json/list') {
      response.writeHead(404).end()
      return
    }
    response.writeHead(200, {'Content-Type': 'application/json'})
    response.end(JSON.stringify(targets))
  }
  const server = http.createServer((request, response) => handler(request, response))
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as AddressInfo
  const url = `http://127.0.0.1:${String(address.port)}`
  let closed = false
  const entry: TestCdpServer = {
    url,
    port: address.port,
    async close(): Promise<void> {
      if (closed) return
      closed = true
      await new Promise<void>(resolve => server.close(() => resolve()))
    },
    setHandler(next): void {
      handler = next
    }
  }
  cleanups.push(() => entry.close())
  return entry
}

function helloWith(frontend: HelloMessage['frontend'], frontendCdp = true): HelloMessage {
  return {
    type: 'hello',
    contract: TESTBED_CONTRACT,
    hostVersion: '1.2.3',
    platform: 'android',
    capabilities: {
      executablePlugins: false,
      blob: false,
      mcp: false,
      eval: false,
      audit: false,
      frontendCdp
    },
    frontend,
    environment: {offline: true},
    sessionId: 'cdp-session'
  }
}

function configFor(targets: CdpTarget[], overrides: Partial<CdpConfig> = {}): CdpConfig & {closeCalls: number} {
  let closeCalls = 0
  const config: CdpConfig & {closeCalls: number} = {
    url: 'http://127.0.0.1:9222',
    endpoints: [{url: 'http://127.0.0.1:9222'}],
    targets,
    capabilities: ['evaluate'],
    transport: 'direct',
    close(): Promise<void> {
      closeCalls += 1
      return Promise.resolve()
    },
    get closeCalls(): number {
      return closeCalls
    },
    ...overrides
  }
  return config
}

function sampleTargets(): CdpTarget[] {
  return [
    {
      id: 'target-main',
      type: 'page',
      title: 'BiliMusic',
      url: 'https://main.localhost/',
      endpointUrl: 'http://127.0.0.1:9222'
    },
    {
      id: 'target-plugin',
      type: 'page',
      title: 'Plugin Two Page',
      url: 'https://plugin-two.localhost/',
      endpointUrl: 'http://127.0.0.1:9223'
    },
    {
      id: 'target-worker',
      type: 'service_worker',
      title: 'Plugin Two Worker',
      url: 'https://plugin-two.localhost/worker.js',
      endpointUrl: 'http://127.0.0.1:9223'
    }
  ]
}

describe('CDP discovery and direct resolution', () => {
  it('fetches and normalizes /json/list targets from a loopback endpoint', async () => {
    const server = await startCdpServer([
      {
        id: 'target-a',
        type: 'page',
        title: 'BiliMusic',
        url: 'https://main.localhost/',
        webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/a',
        extra: {nested: true}
      },
      {id: 42, title: 'ignored'}
    ])
    const targets = await fetchCdpTargets(server.url, 1000)
    expect(targets).toHaveLength(1)
    expect(targets[0]).toMatchObject({
      id: 'target-a',
      type: 'page',
      title: 'BiliMusic',
      url: 'https://main.localhost/',
      webSocketDebuggerUrl: 'ws://127.0.0.1:9222/devtools/page/a',
      endpointUrl: server.url,
      extra: {nested: true}
    })
  })

  it('resolves direct CDP config and rejects non-CDP or invalid frontends', async () => {
    const server = await startCdpServer([{id: 't1', title: 'One', url: 'https://one.localhost/'}])
    const hello = helloWith({
      kind: 'cdp',
      url: `${server.url}/`,
      transport: 'direct',
      capabilities: ['evaluate', 'screenshot']
    })
    const config = await resolveDirectCdp(hello, 1000)
    expect(config).toMatchObject({
      url: server.url,
      transport: 'direct',
      capabilities: ['evaluate', 'screenshot'],
      endpoints: [{url: server.url}]
    })
    expect(config.targets).toHaveLength(1)
    expect(config.targets[0]?.endpointUrl).toBe(server.url)

    await expectCode(resolveDirectCdp(helloWith({kind: 'none', capabilities: []}, false), 1000), 'cdp_unavailable')
    await expectCode(
      resolveDirectCdp(helloWith({kind: 'cdp', url: server.url, capabilities: []}, false), 1000),
      'cdp_unavailable'
    )
    await expectCode(
      resolveDirectCdp(helloWith({kind: 'cdp', url: server.url, transport: 'adb-webview', capabilities: []}), 1000),
      'cdp_unavailable'
    )
    await expectCode(resolveDirectCdp(helloWith({kind: 'cdp', capabilities: []}), 1000), 'cdp_unavailable')
    await expectCode(
      resolveDirectCdp(helloWith({kind: 'cdp', url: 'ws://127.0.0.1:9222', capabilities: []}), 1000),
      'cdp_unavailable'
    )
    const failing = await startCdpServer()
    failing.setHandler((_request, response) => {
      response.writeHead(500).end('nope')
    })
    await expectCode(
      resolveDirectCdp(helloWith({kind: 'cdp', url: failing.url, capabilities: []}), 1000),
      'cdp_unavailable'
    )
    failing.setHandler((_request, response) => {
      response.writeHead(200, {'Content-Type': 'application/json'}).end('{bad json')
    })
    await expectCode(
      resolveDirectCdp(helloWith({kind: 'cdp', url: failing.url, capabilities: []}), 1000),
      'cdp_unavailable'
    )
  })

  it('aggregates Android endpoints and skips sockets that do not respond', async () => {
    const first = await startCdpServer([{id: 'a', title: 'A', url: 'https://a.localhost/'}])
    const second = await startCdpServer([{id: 'b', title: 'B', url: 'https://b.localhost/'}])
    const dead = await startCdpServer([])
    const deadPort = dead.port
    await dead.close()
    const hello = helloWith({
      kind: 'cdp',
      transport: 'adb-webview',
      capabilities: ['evaluate', 'dom']
    })
    let closed = 0
    const config = await resolveAndroidCdpConfig(
      hello,
      [
        {url: first.url, pid: 100, socket: 'webview_devtools_remote_100'},
        {url: `http://127.0.0.1:${String(deadPort)}`, pid: 150, socket: 'webview_devtools_remote_150'},
        {url: second.url, pid: 200, socket: 'webview_devtools_remote_200'}
      ],
      () => {
        closed += 1
        return Promise.resolve()
      },
      1000
    )
    expect(config.transport).toBe('adb-webview')
    expect(config.endpoints).toHaveLength(2)
    expect(config.targets).toHaveLength(2)
    expect(config.targets[0]).toMatchObject({
      id: 'a',
      pid: 100,
      socket: 'webview_devtools_remote_100',
      endpointUrl: first.url
    })
    expect(config.targets[1]).toMatchObject({
      id: 'b',
      pid: 200,
      socket: 'webview_devtools_remote_200',
      endpointUrl: second.url
    })
    await config.close()
    expect(closed).toBe(1)

    const deadAgain = await startCdpServer([])
    const deadAgainPort = deadAgain.port
    await deadAgain.close()
    await expectCode(
      resolveAndroidCdpConfig(
        hello,
        [{url: `http://127.0.0.1:${String(deadAgainPort)}`, pid: 300, socket: 'webview_devtools_remote_300'}],
        () => Promise.resolve(),
        1000
      ),
      'cdp_unavailable'
    )
    await expectCode(
      resolveAndroidCdpConfig(
        helloWith({kind: 'none', capabilities: []}, false),
        [{url: first.url, pid: 1, socket: 'webview_devtools_remote_1'}],
        () => Promise.resolve(),
        1000
      ),
      'cdp_unavailable'
    )
    await expectCode(
      resolveAndroidCdpConfig(hello, [], () => Promise.resolve(), 1000),
      'cdp_unavailable'
    )
  })
})

describe('CDP target selection and connection', () => {
  it('selects targets by plugin, URL, title, id, index and predicate', () => {
    const targets = sampleTargets()
    expect(selectCdpTarget(targets, {plugin: 'PLUGIN TWO PAGE'}).id).toBe('target-plugin')
    expect(selectCdpTarget(targets, {plugin: 'two', id: 'target-worker'}).id).toBe('target-worker')
    expect(selectCdpTarget(targets, {url: 'https://main.localhost/'}).id).toBe('target-main')
    expect(selectCdpTarget(targets, {url: /^https:\/\/plugin-two\.localhost\/$/u}).id).toBe('target-plugin')
    expect(selectCdpTarget(targets, {title: 'BiliMusic'}).id).toBe('target-main')
    expect(selectCdpTarget(targets, {title: /Worker/u}).id).toBe('target-worker')
    expect(selectCdpTarget(targets, {id: 'target-main'}).id).toBe('target-main')
    expect(selectCdpTarget(targets, {index: 2}).id).toBe('target-worker')
    expect(selectCdpTarget(targets, {index: 1, url: /plugin-two/u}).id).toBe('target-worker')
    expect(selectCdpTarget(targets, {predicate: (target: CdpTarget) => target.id === 'target-main'}).id).toBe(
      'target-main'
    )
    expect(selectCdpTarget(targets, undefined, 'bili').id).toBe('target-main')
    expect(selectCdpTarget([targets[0] as CdpTarget], undefined).id).toBe('target-main')
  })

  it('selects the plugin page by stable fields regardless of target order or extra targets', () => {
    const targets = sampleTargets()
    const plugin = targets.find(target => target.id === 'target-plugin') as CdpTarget
    const main = targets.find(target => target.id === 'target-main') as CdpTarget
    const worker = targets.find(target => target.id === 'target-worker') as CdpTarget
    for (const ordered of [
      [main, plugin, worker],
      [worker, plugin, main],
      [plugin, main, worker]
    ]) {
      expect(selectCdpTarget(ordered, {plugin: 'plugin two page'}).id).toBe('target-plugin')
      expect(selectCdpTarget(ordered, {url: 'https://plugin-two.localhost/'}).id).toBe('target-plugin')
      expect(selectCdpTarget(ordered, {title: 'Plugin Two Page'}).id).toBe('target-plugin')
      expectSyncCode(() => selectCdpTarget(ordered, undefined), 'cdp_target_ambiguous')
    }
  })

  it('reports target selection errors and validates selector shapes', () => {
    const targets = sampleTargets()
    expectSyncCode(() => selectCdpTarget(targets, {plugin: 'missing'}), 'cdp_target_not_found')
    expectSyncCode(() => selectCdpTarget(targets, {url: /plugin-two/u}), 'cdp_target_ambiguous')
    expectSyncCode(() => selectCdpTarget(targets, {index: 9}), 'cdp_target_not_found')
    for (const invalid of [
      'bad',
      {unknown: true},
      {plugin: ''},
      {id: ''},
      {url: 5},
      {title: null},
      {index: -1},
      {index: 1.5},
      {predicate: 'nope'}
    ]) {
      expectSyncCode(() => selectCdpTarget(targets, invalid), 'invalid_argument')
    }
  })

  it('maps the selected target to the matching Playwright page among multiple pages and fails closed', async () => {
    const mainPage = {url: () => 'https://main.localhost/', title: () => Promise.resolve('BiliMusic')}
    const pluginPage = {url: () => 'https://plugin-two.localhost/', title: () => Promise.resolve('Plugin Two')}
    const pages = [mainPage, pluginPage]
    const closes: number[] = []
    const module = {
      chromium: {
        connectOverCDP: () =>
          Promise.resolve({
            contexts: () => [{pages: () => pages}],
            close: () => {
              closes.push(1)
              return Promise.resolve()
            }
          })
      }
    }
    const targets = sampleTargets()
    const pluginTarget = targets.find(target => target.id === 'target-plugin') as CdpTarget
    const connection = await connectWithPlaywright(module, 'http://127.0.0.1:9223', pluginTarget)
    expect(connection.page).toBe(pluginPage)
    expect(closes).toHaveLength(0)
    await connection.close?.()
    expect(closes).toHaveLength(1)

    const missingTarget = {...pluginTarget, url: 'https://missing.localhost/', title: 'Missing'}
    await expectCode(connectWithPlaywright(module, 'http://127.0.0.1:9223', missingTarget), 'cdp_target_not_found')
    expect(closes).toHaveLength(2)

    const workerTarget = targets.find(target => target.id === 'target-worker') as CdpTarget
    await expectCode(connectWithPlaywright(module, 'http://127.0.0.1:9223', workerTarget), 'cdp_target_not_found')
    expect(closes).toHaveLength(3)
  })

  it('uses the target title to disambiguate Playwright pages that share a URL', async () => {
    const firstPage = {url: () => 'https://main.localhost/', title: () => Promise.resolve('Main')}
    const secondPage = {url: () => 'https://main.localhost/', title: () => Promise.resolve('Plugin')}
    const module = {
      chromium: {
        connectOverCDP: () => Promise.resolve({contexts: () => [{pages: () => [firstPage, secondPage]}]})
      }
    }
    const target = {
      id: 'target-plugin',
      type: 'page',
      title: 'Plugin',
      url: 'https://main.localhost/',
      endpointUrl: 'http://127.0.0.1:9223'
    }
    const connection = await connectWithPlaywright(module, target.endpointUrl, target)
    expect(connection.page).toBe(secondPage)
  })

  it('connects with a custom connector and closes connector and config once', async () => {
    const targets = sampleTargets()
    const config = configFor(targets)
    const observed: Array<{url: string; id: string}> = []
    let connectorClosed = 0
    const session = await connectCdp(
      config,
      {
        target: {plugin: 'plugin two page'},
        connector: (url, target): CdpConnection => {
          observed.push({url, id: target.id})
          return {
            page: {kind: 'page'},
            browser: {kind: 'browser'},
            close: () => {
              connectorClosed += 1
              return Promise.resolve()
            }
          }
        }
      },
      {plugin: 'one'}
    )
    expect(observed).toEqual([{url: 'http://127.0.0.1:9223', id: 'target-plugin'}])
    expect(session.target.id).toBe('target-plugin')
    expect(session.page).toEqual({kind: 'page'})
    expect(session.browser).toEqual({kind: 'browser'})
    expect(session.config).toBe(config)
    await session.close()
    await session.close()
    expect(connectorClosed).toBe(1)
    expect(config.closeCalls).toBe(1)

    const defaulted = await connectCdp(
      config,
      {
        connector: () => ({page: 'default-page'})
      },
      {id: 'target-main'}
    )
    expect(defaulted.target.id).toBe('target-main')
    await defaulted.close()
  })

  it('maps connector failures, missing pages, timeouts and invalid options', async () => {
    const config = configFor(sampleTargets())
    const error = await expectCode(
      connectCdp(config, {
        target: {id: 'target-main'},
        connector: () => {
          throw new Error('boom')
        }
      }),
      'cdp_connector_unavailable'
    )
    expect(error.code).toBe('cdp_connector_unavailable')
    expect(config.closeCalls).toBe(1)

    const missingPage = configFor(sampleTargets())
    await expectCode(
      connectCdp(missingPage, {target: {id: 'target-main'}, connector: () => ({page: undefined})}),
      'cdp_connector_unavailable'
    )
    expect(missingPage.closeCalls).toBe(1)

    const timedOut = configFor(sampleTargets())
    await expectCode(
      connectCdp(timedOut, {
        target: {id: 'target-main'},
        timeoutMs: 20,
        connector: () => new Promise<CdpConnection>(() => {})
      }),
      'cdp_unavailable'
    )
    expect(timedOut.closeCalls).toBe(1)

    const untouched = configFor(sampleTargets())
    await expectCode(connectCdp(untouched, {target: {id: 'missing'}}), 'cdp_target_not_found')
    expect(untouched.closeCalls).toBe(0)

    const invalidOptions: unknown[] = [null, 'bad', {unknown: true}, {timeoutMs: 0}, {connector: 'not-function'}]
    for (const options of invalidOptions) {
      await expectCode(connectCdp(configFor(sampleTargets()), options as never), 'invalid_argument')
    }
  })

  it.skipIf(hasPlaywrightCore)('reports cdp_connector_unavailable when playwright-core is not installed', async () => {
    const server = await startCdpServer([{id: 't1', title: 'One', url: 'https://one.localhost/'}])
    const config = await resolveDirectCdp(helloWith({kind: 'cdp', url: server.url, capabilities: []}), 1000)
    await expectCode(connectCdp(config), 'cdp_connector_unavailable')
  })
})

describe('Testbed CDP namespace with stub backends', () => {
  it('resolves direct CDP before a session and connects with the env selector', async () => {
    const cdpServer = await startCdpServer([
      {id: 'target-main', title: 'BiliMusic', url: 'https://main.localhost/'},
      {id: 'target-plugin', title: 'Plugin Two', url: 'https://plugin-two.localhost/'}
    ])
    const dir = await tempDir()
    const tokenFile = join(dir, 'control.token')
    const stub = await startStub({
      tokenFile,
      frontend: {kind: 'cdp', url: cdpServer.url, transport: 'direct', capabilities: ['evaluate']},
      capabilities: {frontendCdp: true}
    })
    cleanups.push(() => stub.stop())
    const testbed = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      env: {cdp: {target: {plugin: 'plugin-two'}}}
    })
    cleanups.push(() => testbed.close())

    const config = await testbed.cdp.config()
    expect(stub.handshakeCount).toBe(1)
    expect(config.transport).toBe('direct')
    expect(config.targets).toHaveLength(2)
    expect(config.capabilities).toEqual(['evaluate'])
    await config.close()

    const session = await testbed.openSession({reset: false})
    expect(stub.handshakeCount).toBe(2)
    const observed: string[] = []
    const connected = await testbed.cdp.connect({
      connector: (url, target) => {
        observed.push(`${url}|${target.id}`)
        return {page: target.id}
      }
    })
    expect(observed).toEqual([`${cdpServer.url}|target-plugin`])
    expect(connected.target.id).toBe('target-plugin')
    await connected.close()
    await session.close()
    const result = await testbed.close()
    expect(result.observed).toBe('none')
  })

  it('respects env.cdp.enabled and reports cdp_unavailable for non-CDP frontends', async () => {
    const dir = await tempDir()
    const tokenFile = join(dir, 'control.token')
    const stub = await startStub({
      tokenFile,
      frontend: {kind: 'none', capabilities: []},
      capabilities: {frontendCdp: false}
    })
    cleanups.push(() => stub.stop())
    const disabled = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      env: {cdp: {enabled: false}}
    })
    cleanups.push(() => disabled.close())
    await expectCode(disabled.cdp.config(), 'cdp_unavailable')
    expect(stub.handshakeCount).toBe(0)

    const enabled = await createTestbed({
      endpoint: {ws: stub.ws, tokenFile},
      env: {cdp: {enabled: true}}
    })
    cleanups.push(() => enabled.close())
    await expectCode(enabled.cdp.config(), 'cdp_unavailable')
    expect(stub.handshakeCount).toBe(1)
  })
})

interface AndroidCdpFixture {
  testbed: Awaited<ReturnType<typeof createTestbedWithAdapters>>
  stub: Awaited<ReturnType<typeof startStub>>
  state: ReturnType<typeof createFakeAndroid>['state']
  mainServer: TestCdpServer
  pluginServer: TestCdpServer
  pkg: string
}

async function setupAndroidCdp(
  options: {
    cdpEnabled?: boolean
    withPluginServer?: boolean
    frontendCdp?: boolean
    stubFrontend?: NonNullable<StubOptions['frontend']>
    pids?: (pkg: string) => Record<string, number[]>
    shellOverride?: NonNullable<NonNullable<Parameters<typeof createFakeAndroid>[0]>['shellOverride']>
  } = {}
): Promise<AndroidCdpFixture> {
  const pkg = 'app.bilimusic.mobile.testbed.v1'
  const mainServer = await startCdpServer([{id: 'target-main', title: 'BiliMusic', url: 'https://main.localhost/'}])
  const pluginServer = await startCdpServer([
    {id: 'target-plugin', title: 'Plugin Two', url: 'https://plugin-two.localhost/'}
  ])
  const stub = await startStub({
    hostVersion: '1.2.3',
    platform: 'android',
    hostApiVersion: 2,
    frontend: options.stubFrontend ?? {
      kind: 'cdp',
      transport: 'adb-webview',
      capabilities: ['evaluate', 'screenshot', 'dom']
    },
    capabilities: {frontendCdp: options.frontendCdp ?? true}
  })
  cleanups.push(() => stub.stop())
  const pids = options.pids?.(pkg) ?? {
    [pkg]: [100],
    [`${pkg}:plugin_renderer`]: [200]
  }
  if (options.withPluginServer === false) await pluginServer.close()
  const forwardPorts: Record<string, number> = {
    [`tcp:${String(stub.port)}`]: stub.port,
    'localabstract:webview_devtools_remote_100': mainServer.port,
    'localabstract:webview_devtools_remote_200': pluginServer.port
  }
  const {runtime, state} = createFakeAndroid({
    installed: {[pkg]: {versionName: '1.2.3', versionCode: 1, debuggable: true}},
    pids,
    readyText: launchId =>
      JSON.stringify({
        ...stub.readyRecord(),
        identifier: pkg,
        platform: 'android',
        tokenFile: 'run/control.token',
        ...(launchId === undefined ? {} : {launchId})
      }),
    tokenText: () => stub.token,
    forwardPorts,
    ...(options.shellOverride === undefined ? {} : {shellOverride: options.shellOverride})
  })
  const shutdown: StubHandler = () => {
    state.exitRecordText = () =>
      JSON.stringify({
        contract: TESTBED_CONTRACT,
        instanceId: stub.instanceId,
        code: 0,
        reason: 'shutdown',
        at: '2026-12-29T12:00:00Z',
        ...(state.latestLaunchId === undefined ? {} : {launchId: state.latestLaunchId})
      })
    state.pids = {}
    return {result: {ok: true}}
  }
  stub.setHandler('shutdown', shutdown)
  const testbed = await createTestbedWithAdapters(
    {
      env: {
        offline: true,
        hostVersion: '1.2.3',
        endpoint: {android: {device: {serial: 'emulator-5554'}}},
        ...(options.cdpEnabled === undefined ? {} : {cdp: {enabled: options.cdpEnabled}})
      },
      readyTimeoutMs: 1000
    },
    {android: new AndroidHostAdapter(runtime)}
  )
  cleanups.push(() => testbed.close())
  return {testbed, stub, state, mainServer, pluginServer, pkg}
}

describe('Android CDP through adb forward', () => {
  it('discovers webview_devtools_remote sockets, aggregates targets and cleans forwards', async () => {
    const fixture = await setupAndroidCdp()
    const config = await fixture.testbed.cdp.config()
    expect(config.transport).toBe('adb-webview')
    expect(config.endpoints).toHaveLength(2)
    expect(config.targets).toHaveLength(2)
    const sockets = config.targets
      .map(target => target.socket)
      .sort((left, right) => String(left).localeCompare(String(right)))
    expect(sockets).toEqual(['webview_devtools_remote_100', 'webview_devtools_remote_200'])
    expect(config.targets.find(target => target.id === 'target-plugin')).toMatchObject({
      pid: 200,
      endpointUrl: fixture.pluginServer.url
    })
    expect(
      fixture.state.calls.some(call =>
        call.args.join(' ').includes('forward tcp:0 localabstract:webview_devtools_remote_200')
      )
    ).toBe(true)

    const observed: string[] = []
    let connectorClosed = 0
    const connected = await fixture.testbed.cdp.connect({
      target: {plugin: 'plugin-two'},
      connector: (url, target) => {
        observed.push(`${url}|${target.id}`)
        return {
          page: target.id,
          close: () => {
            connectorClosed += 1
            return Promise.resolve()
          }
        }
      }
    })
    expect(observed).toEqual([`${fixture.pluginServer.url}|target-plugin`])
    await connected.close()
    expect(connectorClosed).toBe(1)
    expect(fixture.state.removedForwards).toContain(fixture.pluginServer.port)
    expect(fixture.state.removedForwards).toContain(fixture.mainServer.port)

    const dangling = await fixture.testbed.cdp.connect({
      target: {id: 'target-main'},
      connector: () => ({page: 'dangling', close: () => Promise.resolve()})
    })
    expect(dangling.target.id).toBe('target-main')
    await fixture.testbed.openSession({reset: false})
    const result = await fixture.testbed.close()
    expect(result).toMatchObject({observed: 'record', reason: 'shutdown'})
    expect(fixture.state.removedForwards).toContain(fixture.stub.port)
  })

  it('falls back to ps -A -o PID,NAME, skips dead sockets, and reports missing sockets', async () => {
    const fallback = await setupAndroidCdp({
      withPluginServer: false,
      shellOverride: (command: string) => {
        if (command.startsWith('pidof ')) return {stdout: '', stderr: '', exitCode: 1}
        return undefined
      }
    })
    const config = await fallback.testbed.cdp.config()
    expect(config.endpoints).toHaveLength(1)
    expect(config.targets).toHaveLength(1)
    expect(config.targets[0]?.id).toBe('target-main')
    await config.close()
    await fallback.testbed.close()

    const missing = await setupAndroidCdp({pids: () => ({})})
    await expectCode(missing.testbed.cdp.config(), 'cdp_unavailable')
    expect(missing.state.calls.some(call => call.args.join(' ').includes('localabstract:'))).toBe(false)
    await missing.testbed.close()
  })

  it('reports cdp_unavailable when disabled or when the host does not advertise CDP', async () => {
    const disabled = await setupAndroidCdp({cdpEnabled: false})
    await expectCode(disabled.testbed.cdp.config(), 'cdp_unavailable')
    const bootstrapPath = [...disabled.state.files.keys()].find(path => path.includes('/run/bootstrap/'))
    expect(JSON.parse(disabled.state.files.get(bootstrapPath ?? '') ?? '{}')).toMatchObject({cdp: false})
    expect(disabled.state.calls.some(call => call.args.join(' ').includes('localabstract:'))).toBe(false)
    await disabled.testbed.close()

    const none = await setupAndroidCdp({
      stubFrontend: {kind: 'none', capabilities: []},
      pids: () => ({'app.bilimusic.mobile.testbed.v1': [100]})
    })
    await expectCode(none.testbed.cdp.config(), 'cdp_unavailable')
    expect(none.state.calls.some(call => call.args.join(' ').includes('localabstract:'))).toBe(false)
    await none.testbed.close()
  })

  it('discovers the plugin_renderer pid dynamically on each config and never forwards stale sockets', async () => {
    const fixture = await setupAndroidCdp()
    const first = await fixture.testbed.cdp.config()
    expect(first.targets.find(target => target.id === 'target-plugin')).toMatchObject({
      pid: 200,
      socket: 'webview_devtools_remote_200'
    })
    await first.close()

    fixture.state.pids = {
      [fixture.pkg]: [101],
      [`${fixture.pkg}:plugin_renderer`]: [201]
    }
    fixture.state.forwardPorts['localabstract:webview_devtools_remote_101'] = fixture.mainServer.port
    fixture.state.forwardPorts['localabstract:webview_devtools_remote_201'] = fixture.pluginServer.port
    fixture.state.calls.length = 0
    const second = await fixture.testbed.cdp.config()
    expect(second.targets.find(target => target.id === 'target-plugin')).toMatchObject({
      pid: 201,
      socket: 'webview_devtools_remote_201'
    })
    expect(second.targets.find(target => target.id === 'target-main')).toMatchObject({pid: 101})
    expect(
      fixture.state.calls.some(call =>
        call.args.join(' ').includes('forward tcp:0 localabstract:webview_devtools_remote_201')
      )
    ).toBe(true)
    expect(
      fixture.state.calls.some(call =>
        call.args.join(' ').includes('forward tcp:0 localabstract:webview_devtools_remote_200')
      )
    ).toBe(false)
    expect(fixture.state.calls.some(call => call.args.join(' ').includes(`pidof ${fixture.pkg}:plugin_renderer`))).toBe(
      true
    )
    await second.close()
    await fixture.testbed.close()
  })

  it('falls back to ps -A -o PID,NAME when only the plugin_renderer pidof lookup fails', async () => {
    const fixture = await setupAndroidCdp({
      shellOverride: (command: string) => {
        if (command.endsWith(':plugin_renderer') && command.startsWith('pidof ')) {
          return {stdout: '', stderr: '', exitCode: 1}
        }
        return undefined
      }
    })
    const config = await fixture.testbed.cdp.config()
    expect(config.targets.find(target => target.id === 'target-plugin')).toMatchObject({
      pid: 200,
      socket: 'webview_devtools_remote_200'
    })
    expect(fixture.state.calls.some(call => call.args.join(' ').includes('ps -A -o PID,NAME'))).toBe(true)
    await config.close()
    await fixture.testbed.close()
  })

  it('reports cdp_unavailable without forwarding when frontendCdp capability is false', async () => {
    const fixture = await setupAndroidCdp({
      frontendCdp: false,
      stubFrontend: {
        kind: 'cdp',
        transport: 'adb-webview',
        capabilities: ['evaluate']
      }
    })
    await expectCode(fixture.testbed.cdp.config(), 'cdp_unavailable')
    expect(fixture.state.calls.some(call => call.args.join(' ').includes('localabstract:'))).toBe(false)
    await fixture.testbed.close()
  })
})
