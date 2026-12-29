import type {HelloMessage} from '../contract.js'
import {TestbedError} from '../errors.js'
import type {
  CdpConfig,
  CdpConnectOptions,
  CdpConnection,
  CdpConnector,
  CdpEndpoint,
  CdpSession,
  CdpTarget,
  CdpTargetSelector,
  CdpTransport
} from './types.js'
import {fetchCdpTargets} from './http.js'
import {isRecord} from '../validate.js'

const DEFAULT_CDP_TIMEOUT_MS = 10_000

interface PlaywrightPageLike {
  url?: () => string
  title?: () => Promise<string>
}

interface PlaywrightContextLike {
  pages?: () => PlaywrightPageLike[]
}

interface PlaywrightBrowserLike {
  contexts?: () => PlaywrightContextLike[]
  close?: () => Promise<void>
}

interface PlaywrightModuleLike {
  chromium?: {
    connectOverCDP?: (url: string) => Promise<PlaywrightBrowserLike>
  }
}

function requireFrontend(hello: HelloMessage): {transport: CdpTransport; capabilities: string[]} {
  if (hello.frontend.kind !== 'cdp' || hello.capabilities.frontendCdp !== true) {
    throw new TestbedError('cdp_unavailable', 'testbed frontend does not report CDP support')
  }
  const transport = hello.frontend.transport ?? 'direct'
  if (transport !== 'direct' && transport !== 'adb-webview') {
    throw new TestbedError('cdp_unavailable', 'testbed frontend reports an unsupported CDP transport')
  }
  return {transport, capabilities: [...hello.frontend.capabilities]}
}

/** Resolves a direct CDP endpoint reported by the testbed hello message. */
export async function resolveDirectCdp(hello: HelloMessage, timeoutMs: number): Promise<CdpConfig> {
  const {transport, capabilities} = requireFrontend(hello)
  if (transport !== 'direct') {
    throw new TestbedError('cdp_unavailable', 'direct CDP resolver requires the direct transport')
  }
  const frontendUrl = hello.frontend.url
  if (typeof frontendUrl !== 'string' || frontendUrl.length === 0) {
    throw new TestbedError('cdp_unavailable', 'testbed frontend did not report a CDP URL')
  }
  let parsed: URL
  try {
    parsed = new URL(frontendUrl)
  } catch {
    throw new TestbedError('cdp_unavailable', 'testbed frontend CDP URL is invalid')
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new TestbedError('cdp_unavailable', 'testbed frontend CDP URL must be HTTP')
  }
  const base = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/$/u, '')}`
  const targets = await fetchCdpTargets(base, timeoutMs)
  return {
    url: base,
    endpoints: [{url: base}],
    targets,
    capabilities,
    transport,
    close: async () => {}
  }
}

/** Builds an Android CDP config from already forwarded local endpoints. */
export async function resolveAndroidCdpConfig(
  hello: HelloMessage,
  endpoints: readonly {url: string; pid: number; socket: string}[],
  close: () => Promise<void>,
  timeoutMs: number
): Promise<CdpConfig> {
  const {transport, capabilities} = requireFrontend(hello)
  if (transport !== 'adb-webview') {
    throw new TestbedError('cdp_unavailable', 'Android CDP requires the adb-webview transport')
  }
  if (endpoints.length === 0) {
    throw new TestbedError('cdp_unavailable', 'no Android WebView DevTools endpoints were discovered')
  }
  const targets: CdpTarget[] = []
  const activeEndpoints: CdpEndpoint[] = []
  for (const endpoint of endpoints) {
    try {
      const discovered = await fetchCdpTargets(endpoint.url, timeoutMs, {pid: endpoint.pid, socket: endpoint.socket})
      activeEndpoints.push({url: endpoint.url, pid: endpoint.pid, socket: endpoint.socket})
      targets.push(...discovered)
    } catch {
      // A stale or non-DevTools socket must not hide healthy endpoints.
    }
  }
  if (activeEndpoints.length === 0) {
    throw new TestbedError('cdp_unavailable', 'no Android WebView DevTools endpoint responded')
  }
  return {
    url: activeEndpoints[0]?.url ?? endpoints[0]?.url ?? '',
    endpoints: activeEndpoints,
    targets,
    capabilities,
    transport,
    close
  }
}

const SELECTOR_FIELDS = ['plugin', 'url', 'title', 'id', 'index', 'predicate']

function validateSelectorKeys(record: Record<string, unknown>): void {
  for (const key of Object.keys(record)) {
    if (!SELECTOR_FIELDS.includes(key)) {
      throw new TestbedError('invalid_argument', `CDP target selector has an unknown field: ${key}`)
    }
  }
}

function selectorString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new TestbedError('invalid_argument', `CDP target ${field} must be a non-empty string`)
  }
  return value
}

function selectorPattern(value: unknown, field: string): string | RegExp {
  if (typeof value !== 'string' && !(value instanceof RegExp)) {
    throw new TestbedError('invalid_argument', `CDP target ${field} must be a string or RegExp`)
  }
  return value
}

function selectorIndex(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new TestbedError('invalid_argument', 'CDP target index must be a non-negative integer')
  }
  return value
}

function selectorPredicate(value: unknown): (target: CdpTarget) => boolean {
  if (typeof value !== 'function') {
    throw new TestbedError('invalid_argument', 'CDP target predicate must be a function')
  }
  return value as (target: CdpTarget) => boolean
}

function validateSelector(selector: unknown): CdpTargetSelector {
  if (selector === undefined) return {}
  if (!isRecord(selector)) {
    throw new TestbedError('invalid_argument', 'CDP target selector must be an object')
  }
  validateSelectorKeys(selector)
  const result: CdpTargetSelector = {}
  if (selector.plugin !== undefined) result.plugin = selectorString(selector.plugin, 'plugin')
  if (selector.id !== undefined) result.id = selectorString(selector.id, 'id')
  if (selector.url !== undefined) result.url = selectorPattern(selector.url, 'url')
  if (selector.title !== undefined) result.title = selectorPattern(selector.title, 'title')
  if (selector.index !== undefined) result.index = selectorIndex(selector.index)
  if (selector.predicate !== undefined) result.predicate = selectorPredicate(selector.predicate)
  return result
}
function matchesPattern(value: string | undefined, pattern: string | RegExp | undefined): boolean {
  if (pattern === undefined) return true
  if (value === undefined) return false
  if (typeof pattern === 'string') return value === pattern
  pattern.lastIndex = 0
  return pattern.test(value)
}

function matchesSelector(target: CdpTarget, selector: CdpTargetSelector): boolean {
  if (selector.id !== undefined && target.id !== selector.id) return false
  if (selector.plugin !== undefined) {
    const needle = selector.plugin.toLowerCase()
    const haystack = [target.id, target.title, target.url]
      .filter(item => typeof item === 'string')
      .join(' ')
      .toLowerCase()
    if (!haystack.includes(needle)) return false
  }
  if (!matchesPattern(target.url, selector.url)) return false
  if (!matchesPattern(target.title, selector.title)) return false
  if (selector.predicate !== undefined && !selector.predicate(target)) return false
  return true
}

/** Selects one CDP target using the provided selector. */
export function selectCdpTarget(
  targets: readonly CdpTarget[],
  selectorInput: unknown,
  defaultPlugin?: string
): CdpTarget {
  const selector = validateSelector(selectorInput)
  const hasCriteria =
    selector.plugin !== undefined ||
    selector.url !== undefined ||
    selector.title !== undefined ||
    selector.id !== undefined ||
    selector.predicate !== undefined
  if (!hasCriteria && selector.index === undefined && defaultPlugin !== undefined) {
    return selectCdpTarget(targets, {plugin: defaultPlugin})
  }
  const filtered = hasCriteria ? targets.filter(target => matchesSelector(target, selector)) : [...targets]
  if (selector.index !== undefined) {
    const selected = filtered[selector.index]
    if (selected === undefined) {
      throw new TestbedError('cdp_target_not_found', 'no CDP target matches the requested selector', {
        details: {selector: selectorWithoutPredicate(selector), index: selector.index}
      })
    }
    return selected
  }
  if (filtered.length === 0) {
    throw new TestbedError('cdp_target_not_found', 'no CDP target matches the requested selector', {
      details: {selector: selectorWithoutPredicate(selector)}
    })
  }
  if (filtered.length > 1) {
    throw new TestbedError('cdp_target_ambiguous', 'multiple CDP targets match the requested selector', {
      details: {targetIds: filtered.map(target => target.id)}
    })
  }
  return filtered[0] as CdpTarget
}

function selectorWithoutPredicate(selector: CdpTargetSelector): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(selector)) {
    if (key === 'predicate') continue
    result[key] = value instanceof RegExp ? value.source : value
  }
  return result
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false
    const finish = (error: TestbedError | undefined, value?: T): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined) reject(error)
      else resolve(value as T)
    }
    const timer = setTimeout(() => finish(new TestbedError('cdp_unavailable', message)), timeoutMs)
    void promise
      .then(
        value => finish(undefined, value),
        error => {
          if (error instanceof TestbedError) finish(error)
          else finish(new TestbedError('cdp_unavailable', message))
        }
      )
      .catch(() => undefined)
  })
}

async function loadPlaywrightModule(): Promise<PlaywrightModuleLike> {
  try {
    const specifier: string = 'playwright-core'
    return (await import(specifier)) as PlaywrightModuleLike
  } catch {
    throw new TestbedError(
      'cdp_connector_unavailable',
      'playwright-core is not installed; install it or pass a custom connector'
    )
  }
}

function collectPlaywrightPages(browser: PlaywrightBrowserLike): PlaywrightPageLike[] {
  const contexts = browser.contexts?.() ?? []
  return contexts.flatMap(context => context.pages?.() ?? [])
}

function readPageUrl(page: PlaywrightPageLike): string | undefined {
  if (typeof page.url !== 'function') return undefined
  try {
    const url = page.url()
    return typeof url === 'string' ? url : undefined
  } catch {
    return undefined
  }
}

async function readPageTitle(page: PlaywrightPageLike): Promise<string | undefined> {
  if (typeof page.title !== 'function') return undefined
  try {
    const title = await page.title()
    return typeof title === 'string' ? title : undefined
  } catch {
    return undefined
  }
}

function isPageTarget(target: CdpTarget): boolean {
  return target.type === undefined || target.type === 'page' || target.type === 'webview'
}

async function pagesMatchingTitle(pages: readonly PlaywrightPageLike[], title: string): Promise<PlaywrightPageLike[]> {
  const matches: PlaywrightPageLike[] = []
  for (const page of pages) {
    if ((await readPageTitle(page)) === title) matches.push(page)
  }
  return matches
}

function selectUniquePage(matches: readonly PlaywrightPageLike[]): PlaywrightPageLike | undefined {
  return matches.length === 1 ? matches[0] : undefined
}

async function matchMultiplePages(
  pages: readonly PlaywrightPageLike[],
  target: CdpTarget
): Promise<PlaywrightPageLike | undefined> {
  if (target.url !== undefined) {
    const urlMatches = pages.filter(page => readPageUrl(page) === target.url)
    if (urlMatches.length === 0) return undefined
    if (urlMatches.length === 1) return urlMatches[0]
    if (target.title === undefined) return undefined
    return selectUniquePage(await pagesMatchingTitle(urlMatches, target.title))
  }
  if (target.title === undefined) return undefined
  return selectUniquePage(await pagesMatchingTitle(pages, target.title))
}

async function matchPlaywrightPage(
  pages: readonly PlaywrightPageLike[],
  target: CdpTarget
): Promise<PlaywrightPageLike | undefined> {
  if (pages.length === 0 || !isPageTarget(target)) return undefined
  if (pages.length === 1) {
    const only = pages[0] as PlaywrightPageLike
    if (target.url !== undefined && readPageUrl(only) !== target.url) return undefined
    return only
  }
  return matchMultiplePages(pages, target)
}

/** Connects with a loaded Playwright-like module and maps the selected target to one page. */
export async function connectWithPlaywright(
  module: PlaywrightModuleLike,
  url: string,
  target: CdpTarget
): Promise<CdpConnection> {
  const connect = module.chromium?.connectOverCDP
  if (typeof connect !== 'function') {
    throw new TestbedError('cdp_connector_unavailable', 'playwright-core does not expose chromium.connectOverCDP')
  }
  let browser: PlaywrightBrowserLike
  try {
    browser = await connect(url)
  } catch {
    throw new TestbedError('cdp_unavailable', 'unable to connect to the CDP endpoint')
  }
  const pages = collectPlaywrightPages(browser)
  const page = await matchPlaywrightPage(pages, target)
  if (page === undefined) {
    try {
      await browser.close?.()
    } catch {
      // Best-effort cleanup of a connection whose pages do not match the selected target.
    }
    throw new TestbedError('cdp_target_not_found', 'CDP target could not be matched to a unique page', {
      details: {targetId: target.id, pageCount: pages.length}
    })
  }
  return {
    page,
    browser,
    close: async () => {
      await browser.close?.()
    }
  }
}

async function defaultConnector(url: string, target: CdpTarget): Promise<CdpConnection> {
  const module = await loadPlaywrightModule()
  return connectWithPlaywright(module, url, target)
}

function validateTimeout(value: unknown): number {
  if (value === undefined) return DEFAULT_CDP_TIMEOUT_MS
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    throw new TestbedError('invalid_argument', 'CDP timeoutMs must be a positive finite number')
  }
  return value
}

/** Connects to a selected target through the default or a caller-provided connector. */
export async function connectCdp(
  config: CdpConfig,
  options: CdpConnectOptions = {},
  defaultSelector?: CdpTargetSelector
): Promise<CdpSession> {
  const rawOptions: unknown = options
  if (!isRecord(rawOptions)) {
    throw new TestbedError('invalid_argument', 'CDP connect options must be an object')
  }
  for (const key of Object.keys(rawOptions)) {
    if (!['target', 'connector', 'timeoutMs'].includes(key)) {
      throw new TestbedError('invalid_argument', `CDP connect options has an unknown field: ${key}`)
    }
  }
  const timeoutMs = validateTimeout(rawOptions.timeoutMs)
  if (rawOptions.connector !== undefined && typeof rawOptions.connector !== 'function') {
    throw new TestbedError('invalid_argument', 'CDP connector must be a function')
  }
  const selector = rawOptions.target ?? defaultSelector
  const target = selectCdpTarget(config.targets, selector)
  const connector: CdpConnector =
    rawOptions.connector === undefined ? defaultConnector : (rawOptions.connector as CdpConnector)
  let rawConnection: unknown
  try {
    rawConnection = await withTimeout(
      Promise.resolve(connector(target.endpointUrl, target)),
      timeoutMs,
      'CDP connection timed out'
    )
  } catch (error) {
    await config.close().catch(() => undefined)
    if (error instanceof TestbedError) throw error
    throw new TestbedError('cdp_connector_unavailable', 'CDP connector failed')
  }
  if (!isRecord(rawConnection) || rawConnection.page === undefined) {
    await config.close().catch(() => undefined)
    throw new TestbedError('cdp_connector_unavailable', 'CDP connector did not return a page')
  }
  const connection = rawConnection as unknown as CdpConnection
  let closed = false
  return {
    page: connection.page,
    ...(connection.browser === undefined ? {} : {browser: connection.browser}),
    target,
    config,
    async close(): Promise<void> {
      if (closed) return
      closed = true
      let firstError: unknown
      try {
        await connection.close?.()
      } catch (error) {
        firstError = error
      }
      try {
        await config.close()
      } catch (error) {
        firstError ??= error
      }
      if (firstError instanceof Error) throw firstError
    }
  }
}
