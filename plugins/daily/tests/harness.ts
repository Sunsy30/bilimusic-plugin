import type {Handle, Json, Sdk} from '@bilimusic/plugin-sdk'
import type {DailyActions} from '../src/controller.ts'
import {createDailyController} from '../src/controller.ts'
import type {DailyViewState} from '../src/viewState.ts'

export const row = {id: 123, name: ' 一首歌 ', ar: [{name: '歌手'}], al: {name: '专辑'}, dt: 240000}
export const expectedSong = {id: '123', title: '一首歌', artists: ['歌手'], album: '专辑', durationMs: 240000}

export type Account = {provider: 'netease'; ref: string; label: string; state: string}
type Entry = {key: string; revision: string; value: Json}

export function codedError(code: string, message = code, extra: Record<string, unknown> = {}) {
  return Object.assign(new Error(message), {code, ...extra})
}

export type DiagnosticPayload = Record<string, unknown> | unknown[] | string | number | boolean | null

export type DiagnosticResponder =
  | DiagnosticPayload
  | ((input: {connection: Handle; signal?: AbortSignal}) => DiagnosticPayload | Promise<DiagnosticPayload>)

const defaultEntitlement = {
  profile: {
    vipType: 11,
    vipRights: {
      associator: {rights: true},
      musicPackage: {rights: true},
      redplus: {rights: false},
      redVipLevel: 7
    }
  }
}

const defaultDailyDiagnostic = {
  data: {
    dailySongs: [
      {fee: 1, privilege: {fee: 1, st: 0, pl: 128000, fl: 320000, maxbr: 999000}},
      {fee: 0, privilege: {fee: 0, st: 0, pl: 128000, fl: 320000, maxbr: 999000}}
    ]
  }
}

async function diagnosticResponse(
  route: 'netease.account-entitlement' | 'netease.daily-songs-diagnostic',
  connection: Handle,
  signal: AbortSignal | undefined,
  diagnostic: HarnessOptions['diagnostic']
): Promise<Json> {
  const field = route === 'netease.account-entitlement' ? 'entitlement' : 'songs'
  const fallback = route === 'netease.account-entitlement' ? defaultEntitlement : defaultDailyDiagnostic
  const configuredValue =
    diagnostic && Object.hasOwn(diagnostic, field)
      ? (diagnostic as Record<string, DiagnosticResponder>)[field]
      : fallback
  const data = typeof configuredValue === 'function' ? await configuredValue({connection, signal}) : configuredValue
  signal?.throwIfAborted()
  return (data ?? null) as Json
}

export type HarnessOptions = {
  accounts?: Account[]
  connectResult?: Account
  preferred?: string
  legacy?: unknown | ((day: string | undefined) => unknown)
  upstream?: unknown | ((connection: string) => unknown)
  storageSeed?: Record<string, Record<string, unknown>>
  diagnostic?: {
    entitlement?: DiagnosticResponder
    songs?: DiagnosticResponder
  }
  capabilities?: Record<string, {granted?: boolean}>
  protocols?: Record<string, number>
  catalog?: Record<string, unknown>
  player?: Record<string, unknown>
  library?: Record<string, unknown>
  http?: Record<string, unknown>
  connect?: () => Promise<Account>
}

export async function setup(options: HarnessOptions = {}) {
  const accounts: Account[] = options.accounts ?? [
    {provider: 'netease', ref: 'local-connection', label: 'Fixture', state: 'connected'}
  ]
  const stores = new Map<string, Map<string, Entry>>()
  let version = 0
  const storageFor = (input: {partition?: {connection?: string}} | undefined) => {
    const ref = input?.partition?.connection ?? ''
    let store = stores.get(ref)
    if (!store) {
      store = new Map()
      stores.set(ref, store)
    }
    return store
  }
  for (const [connection, seed] of Object.entries(options.storageSeed ?? {})) {
    const store = storageFor({partition: {connection}})
    for (const [key, value] of Object.entries(seed)) {
      store.set(key, {key, revision: String(++version), value: structuredClone(value) as Json})
    }
  }
  const requests: {route: string; connection: Handle; query?: Record<string, unknown>}[] = []
  const posts: {handle: Handle; event: string; state: Json}[] = []
  const opened: {id: string; state: Json}[] = []
  const events = new Map<string, ((input: {value: Record<string, unknown>}) => void)[]>()
  const artworkCalls: {bytes: Uint8Array; mime: string}[] = []
  const slots: unknown[] = []
  let handlers: Record<string, (payload: unknown, window: Handle) => unknown> | undefined
  let browse: ((input: {input?: unknown}) => unknown) | undefined
  let openHandler: (() => Promise<Handle>) | undefined
  let pageCount = 0

  const played: unknown[] = []
  const queueEdits: unknown[] = []
  const libraryCommits: unknown[] = []
  const httpRequests: string[] = []

  const sdk = {
    accounts: {
      list: async () => accounts,
      connect: async () => (options.connect ? options.connect() : (options.connectResult ?? accounts[0])),
      async request(
        {route, connection, query}: {route: string; connection: Handle; query?: Record<string, unknown>},
        callOptions?: {signal?: AbortSignal}
      ) {
        callOptions?.signal?.throwIfAborted()
        requests.push({route, connection, query})
        if (query?.selectionOnly) return {status: 200, data: {selected: connection === options.preferred}}
        if (route === 'netease.account-entitlement' || route === 'netease.daily-songs-diagnostic') {
          const data = await diagnosticResponse(route, connection, callOptions?.signal, options.diagnostic)
          return {status: 200, data}
        }
        if (route === 'netease.legacy-daily') {
          const data =
            typeof options.legacy === 'function'
              ? (options.legacy as (day: string | undefined) => unknown)(query?.day as string | undefined)
              : options.legacy
          return {status: 200, data: data ?? null}
        }
        let upstream: unknown = {recommend: [row]}
        if (typeof options.upstream === 'function') {
          upstream = (options.upstream as (connection: string) => unknown)(connection)
        } else if ('upstream' in options) {
          upstream = options.upstream
        }
        return {status: 200, data: upstream ?? null}
      }
    },
    extensions: {
      provide(_descriptor: unknown, handler: (input: {input?: unknown}) => unknown) {
        browse = handler
      }
    },
    commands: {
      bind(id: string, handler: () => Promise<Handle>) {
        if (id === 'open') openHandler = handler
      }
    },
    views: {
      on(event: string, handler: (input: {value: Record<string, unknown>}) => void) {
        const list = events.get(event) ?? []
        list.push(handler)
        events.set(event, list)
      },
      async open(id: string, state: Json) {
        opened.push({id, state})
        return `page-${++pageCount}`
      },
      async post(handle: Handle, event: string, state: Json) {
        posts.push({handle, event, state})
      },
      handle(id: string, value: Record<string, (payload: unknown, window: Handle) => unknown>) {
        if (id === 'daily') handlers = value
      },
      async createArtwork(input: {bytes: Uint8Array; mime: string}) {
        artworkCalls.push(input)
        return `artwork-${artworkCalls.length}`
      },
      async publishSlot(_id: string, model: unknown) {
        slots.push(model)
        return true
      }
    },
    host: {
      getInfo: async () => ({capabilities: options.capabilities ?? {}, protocols: options.protocols ?? {}})
    },
    catalog: {
      resolve: async ({source, candidate}: {source?: {videoId: string; partId?: string}; candidate?: string}) => ({
        tracks: [
          source
            ? {ref: 'track-' + source.videoId, title: '已保存的视频', source}
            : {
                ref: 'candidate-track-' + (candidate ?? ''),
                title: '候选视频',
                source: {videoId: 'BV1candidate0', partId: '1'}
              }
        ]
      }),
      matchExternal: async () => ({decision: 'unmatched'}),
      search: async () => ({items: []}),
      ...options.catalog
    },
    player: {
      run: async (input: unknown) => {
        played.push(input)
      },
      getState: async () => ({queueRevision: 'queue-revision'}),
      editQueue: async (input: unknown) => {
        queueEdits.push(input)
      },
      playList: async (input: unknown) => {
        played.push({playList: input})
      },
      ...options.player
    },
    library: {
      choosePlaylist: async () => ({ref: 'playlist-ref', revision: 'playlist-revision'}),
      commit: async (input: {actions: {kind: string}[]}) => {
        libraryCommits.push(input)
        return {applied: [{index: input.actions.findIndex(action => action.kind === 'playlist.add')}], rejected: []}
      },
      ...options.library
    },
    storage: {
      async get(keys: string[], input: {partition?: {connection?: string}}, callOptions?: {signal?: AbortSignal}) {
        callOptions?.signal?.throwIfAborted()
        const store = storageFor(input)
        return keys
          .map(key => store.get(key))
          .filter((entry): entry is Entry => Boolean(entry))
          .map(entry => ({...entry, value: structuredClone(entry.value)}))
      },
      async commit(
        input: {
          partition?: {connection?: string}
          expected?: Record<string, string | null>
          set?: Record<string, Json>
          delete?: string[]
        },
        callOptions?: {signal?: AbortSignal}
      ) {
        callOptions?.signal?.throwIfAborted()
        const store = storageFor(input)
        for (const [key, expected] of Object.entries(input.expected ?? {})) {
          if (expected !== (store.get(key)?.revision ?? null)) throw codedError('conflict', 'conflict')
        }
        const revision = String(++version)
        for (const [key, value] of Object.entries(input.set ?? {}))
          store.set(key, {key, revision, value: structuredClone(value)})
        for (const key of input.delete ?? []) store.delete(key)
      }
    },
    http: {
      ...options.http,
      request: async (input: {url: string}, callOptions?: {signal?: AbortSignal}) => {
        callOptions?.signal?.throwIfAborted()
        httpRequests.push(input.url)
        const impl = (
          options.http as
            | {request?: (value: {url: string}, opts?: {signal?: AbortSignal}) => Promise<unknown>}
            | undefined
        )?.request
        if (impl) return impl(input, callOptions)
        throw codedError('permission_denied', 'permission_denied')
      }
    }
  }

  const controller = createDailyController(sdk as unknown as Sdk)
  await controller.activate()

  return {
    sdk,
    handlers: handlers as unknown as {
      [K in keyof DailyActions]: (payload: DailyActions[K], window: Handle) => Promise<DailyViewState>
    },
    requests,
    posts,
    opened,
    events,
    artworkCalls,
    slots,
    httpRequests,
    stores,
    played,
    queueEdits,
    libraryCommits,
    get browse() {
      return browse
    },
    get browseHandler() {
      return browse
    },
    async open(): Promise<{handle: Handle; state: DailyViewState}> {
      if (!openHandler) throw new Error('open command not registered')
      const handle = await openHandler()
      const post = [...posts].reverse().find(item => item.handle === handle)
      if (!post) throw new Error('initial state was not posted')
      return {handle, state: post.state as unknown as DailyViewState}
    },
    async act<K extends keyof DailyActions>(
      handle: Handle,
      action: K,
      payload: DailyActions[K]
    ): Promise<DailyViewState> {
      const table = handlers
      if (!table) throw new Error('view handlers not registered')
      const handler = table[action]
      if (!handler) throw new Error(`missing action ${String(action)}`)
      return (await handler(payload, handle)) as DailyViewState
    },
    peek(key: string, connection = 'local-connection') {
      const store = stores.get(connection)
      return store?.get(key)?.value
    },
    setEntry(key: string, value: unknown, connection = 'local-connection') {
      storageFor({partition: {connection}}).set(key, {
        key,
        revision: String(++version),
        value: structuredClone(value) as Json
      })
    }
  }
}
