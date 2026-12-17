import {AsyncLocalStorage} from 'node:async_hooks'
import {
  createSdk,
  decodeSdkValue,
  encodeSdkValue,
  PluginError,
  type BrowseRequest,
  type Json,
  type MethodName,
  type PermissionName,
  type ResolveRequest
} from '@bilimusic/plugin-sdk'
import {
  HOST_CONTRACTS,
  PROTOCOL_VERSIONS,
  STANDARD_COMPONENTS,
  permissionsForCall,
  validateProtocolPayload
} from '@bilimusic/plugin-sdk/contract'
import type {MockState} from './state.js'
import {assertGranted} from './permissions.js'
import {ContentQueue} from './content-queue.js'

export const contentFeatures = [
  'views.open',
  'views.close',
  'views.createArtwork',
  'views.referenceArtwork',
  'player.playList',
  'player.getQueueEntries',
  'player.editQueue'
] as const
type Feature = (typeof contentFeatures)[number]
type Page = {id: string; registration: string; value: Json}
type Descriptor = {id?: string; contract: string; version: number}
type Context = {epoch: number; gesture: boolean; page?: string; active: boolean}
function stale(): never {
  throw new PluginError('stale_context', 'Session changed')
}
function denied(): never {
  throw new PluginError('permission_denied', 'Permission or user action required')
}
function bad(): never {
  throw new PluginError('invalid_argument', 'Invalid content request')
}
function allowedUrl(url: string, allow: Json | undefined) {
  const target = URL.parse(url)
  if (
    !target ||
    target.protocol !== 'https:' ||
    target.username ||
    target.password ||
    url.includes('#') ||
    /%(?:25|2f|5c|2e)/iu.test(target.pathname) ||
    !Array.isArray(allow)
  )
    return false
  return allow.some(rule => {
    if (
      !rule ||
      typeof rule !== 'object' ||
      Array.isArray(rule) ||
      typeof rule.origin !== 'string' ||
      typeof rule.pathPrefix !== 'string'
    )
      return false
    const prefix = rule.pathPrefix
    return (
      URL.parse(rule.origin)?.origin === target.origin &&
      Array.isArray(rule.methods) &&
      rule.methods.includes('GET') &&
      (target.pathname === prefix || target.pathname.startsWith(prefix.endsWith('/') ? prefix : prefix + '/'))
    )
  })
}

export function createContentHost(state: MockState) {
  const pages = new Map<string, Page>()
  const resources = new Map<string, {page: string; data: unknown}>()
  const providers = new Map<string, Descriptor>()
  const context = new AsyncLocalStorage<Context>()
  let sequence = 0
  let epoch = 0
  function scope(name: PermissionName, key: string, value: string, explicit = false) {
    assertGranted([name], state.permissions)
    const list = state.scopes.get(name)?.[key]
    if (list === undefined && !explicit) return
    if (!Array.isArray(list) || !list.includes(value)) denied()
  }
  function authorize(method: MethodName, args: Json[]) {
    const ctx = context.getStore()
    if (state.deactivated || (ctx && (!ctx.active || ctx.epoch !== epoch))) stale()
    assertGranted(permissionsForCall(method, args), state.permissions)
  }
  async function within<T>(gesture: boolean, fn: () => Promise<T>, page?: string) {
    const ctx = {gesture, page, epoch, active: true}
    try {
      return await context.run(ctx, fn)
    } finally {
      ctx.active = false
    }
  }
  function gesture() {
    if (!context.getStore()?.gesture) denied()
  }
  function register(key: string, descriptor: Descriptor) {
    const {contract, version, id} = descriptor
    scope('extensions.provide', 'contracts', contract, true)
    if (
      HOST_CONTRACTS[contract] !== version ||
      !state.contributes?.providers?.some(p => p.contract === contract && p.version === version && p.id === id)
    )
      denied()
    providers.set(key, descriptor)
    return () => {
      providers.delete(key)
    }
  }
  async function provider(method: 'browse' | 'resolve', input: BrowseRequest | ResolveRequest, id?: string) {
    const contract = 'bilimusic.content.' + method
    const descriptor = providers.get(contract + '@1')
    if (!descriptor || (id !== undefined && descriptor.id !== id)) stale()
    scope('extensions.provide', 'contracts', contract, true)
    const token = epoch
    const result = await within(false, () =>
      runtime.dispatch('extension', encodeSdkValue({contract, version: 1, method, input}))
    )
    if (epoch !== token || providers.get(contract + '@1') !== descriptor) stale()
    return result
  }
  async function browse(input: BrowseRequest) {
    const request = validateProtocolPayload('BrowseRequest', input)
    const result = validateProtocolPayload('BrowseResult', await provider('browse', request))
    if (
      result.directory !== request.directory ||
      (request.listRevision !== undefined && request.listRevision !== result.listRevision)
    )
      stale()
    if (
      result.items.length > (input.limit ?? 200) ||
      (result.continuous && (result.order || result.total !== undefined))
    )
      bad()
    return result
  }
  let inFlight: Promise<unknown> = Promise.resolve()
  const queue = new ContentQueue(browse, rows => {
    if (rows.some(({item}) => item.playback && item.playback.kind !== 'track')) {
      scope('catalog.search', 'providers', 'bilibili')
      scope('catalog.search', 'kinds', 'video')
    }
  })
  async function resolveEntry(entry: string, purpose: ResolveRequest['purpose'] = 'play') {
    const target = queue.target(entry)
    const {directory, listRevision, item} = target.source
    const {playback, sourceEntryId} = item
    if (playback?.kind === 'source') return target.commit(opaque('track'))
    if (playback?.kind === 'match') return target.commit(await state.match?.(playback))
    if (playback?.kind !== 'resolve') return target.commit(playback?.kind === 'track' ? playback.track : undefined)
    const req = validateProtocolPayload('ResolveRequest', {directory, listRevision, sourceEntryId, purpose})
    const result = validateProtocolPayload('ResolveResult', await provider('resolve', req, playback.resolver))
    const choice = result.kind === 'candidates' ? result.items[0] : result
    if (choice?.kind === 'track') return target.commit(choice.track)
    return target.commit(choice?.kind === 'source' ? opaque('track') : undefined)
  }
  function opaque(prefix: string) {
    return state.pluginId + '-' + prefix + '-' + String(++sequence)
  }
  async function notify(event: string, instance: string, id: string) {
    await within(
      false,
      () =>
        runtime.dispatch('event', {
          event: 'views.' + event,
          payload: {sequence: ++sequence, atMs: state.now(), value: {id, instance}}
        }),
      instance
    )
  }
  async function open(id: string, value: Json) {
    gesture()
    const view = state.contributes?.views?.find(row => row.id === id)
    if (!view) bad()
    const standard = view.renderer === 'standard'
    scope('views.open', 'renderers', standard ? 'standard' : 'webview', standard)
    const instance = opaque('page')
    pages.set(instance, {id, value, registration: standard ? view.registration : id})
    await notify('opened', instance, id)
    return instance
  }
  async function close(instance: string) {
    const page = pages.get(instance) ?? stale()
    pages.delete(instance)
    for (const [key, ref] of resources) if (ref.page === instance) resources.delete(key)
    await notify('closed', instance, page.id)
  }
  function artwork(page: string, ref: string) {
    const resource = resources.get(ref)
    if (!resource || resource.page !== page || !pages.has(page)) stale()
    return structuredClone(resource.data)
  }
  function addArtwork(method: Feature, value: Json) {
    const page = context.getStore()?.page
    if (!page || !pages.has(page)) bad()
    if (
      method === 'views.referenceArtwork' &&
      !allowedUrl((value as {url: string}).url, state.scopes.get('http.request')?.allow)
    )
      denied()
    const key = opaque('artwork')
    resources.set(key, {page, data: decodeSdkValue(value)})
    return key
  }
  async function send(instance: string, action: string, payload: Json = null) {
    const page = pages.get(instance) ?? stale()
    const result = await within(
      true,
      () => runtime.dispatch('view', {id: page.registration, action, payload, window: instance}),
      instance
    )
    if (pages.get(instance) !== page) stale()
    if (result !== null) page.value = result
    return result
  }
  async function request(method: string, args: Json[], options?: {signal?: AbortSignal; programmatic?: true}) {
    if (method === 'views.post') {
      if (state.deactivated) stale()
      const [instance, , value] = args
      const page = pages.get(instance as string) ?? stale()
      page.value = value as Json
      return null
    }
    const feature = contentFeatures.find(name => name === method)
    if (!feature) throw new PluginError('unsupported', 'Unsupported mock method: ' + method)
    const token = epoch
    const check = () => {
      if (options?.signal?.aborted) throw new PluginError('cancelled', 'Request aborted')
      if (token !== epoch) stale()
      authorize(feature, args)
      if (options?.programmatic && ['views.open', 'player.playList', 'player.editQueue'].includes(method)) denied()
    }
    check()
    const [arg = null, initial = null] = args
    switch (feature) {
      case 'views.open':
        return open(arg as string, initial)
      case 'views.close':
        await close(arg as string)
        return null
      case 'views.referenceArtwork':
      case 'views.createArtwork':
        return addArtwork(feature, arg)
      case 'player.getQueueEntries':
        return queue.read(args[0] as string | undefined)
      case 'player.playList': {
        gesture()
        scope('player.control', 'actions', 'play')
        const position = await queue.play(validateProtocolPayload('PlayListRequest', arg), check)
        if (position.current) {
          inFlight = resolveEntry(position.current)
          void inFlight.catch(() => undefined)
        }
        return position
      }
      case 'player.editQueue': {
        gesture()
        const {revision, edit} = arg as {revision: string; edit: Json}
        const operation = validateProtocolPayload('QueueEntryEdit', edit)
        scope('player.queue.write', 'actions', operation.kind)
        return queue.edit(revision, operation, check)
      }
    }
  }
  const runtime = createSdk({request, register: (_kind, key, descriptor) => register(key, descriptor)})
  function clear() {
    epoch++
    runtime.dispose()
    resources.clear()
    pages.clear()
    queue.clear()
    providers.clear()
  }
  return {
    sdk: runtime.sdk,
    info: {
      protocols: {...HOST_CONTRACTS, ...PROTOCOL_VERSIONS},
      components: Object.keys(STANDARD_COMPONENTS),
      features: [...contentFeatures]
    },
    pages: pages as ReadonlyMap<string, Readonly<Page>>,
    open: (id: string, value: Json = null) => within(true, () => open(id, value)),
    command: (id: string, args: Json = null) =>
      within(true, () => runtime.dispatch('command', {id, args, context: {trigger: 'menu', userInitiated: true}})),
    send,
    artwork,
    browse,
    resolveEntry,
    settled: () => inFlight,
    close,
    clear
  }
}
export type MockContent = ReturnType<typeof createContentHost>
