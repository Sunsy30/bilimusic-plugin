import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'
import {PLUGIN_ID} from './src/plugin.ts'

const NETEASE_COVER_ORIGINS = [
  'https://p1.music.126.net',
  'https://p2.music.126.net',
  'https://p3.music.126.net',
  'https://p4.music.126.net'
]

export default defineBmpluginConfig({
  manifest: {
    id: PLUGIN_ID,
    platforms: ['macos', 'windows', 'linux', 'ios', 'android', 'car', 'harmony'],
    hostApiVersion: 2,
    minAppVersion: '0.6.0',
    permissions: [
      {name: 'views.open', scope: {renderers: ['standard']}},
      {name: 'accounts.connect', scope: {providers: ['netease']}},
      {
        name: 'accounts.request',
        scope: {
          routes: [
            'netease.daily-songs',
            'netease.legacy-daily',
            'netease.account-entitlement',
            'netease.daily-songs-diagnostic'
          ]
        }
      },
      {
        name: 'http.request',
        required: false,
        scope: {
          allow: NETEASE_COVER_ORIGINS.map(origin => ({origin, pathPrefix: '/', methods: ['GET']}))
        }
      },
      {name: 'catalog.search', scope: {providers: ['bilibili'], kinds: ['video']}},
      {name: 'player.control', scope: {actions: ['play']}},
      {name: 'player.read'},
      {name: 'player.queue.write', scope: {actions: ['add']}},
      {name: 'library.write', scope: {actions: ['playlist.add', 'playlist.create']}},
      {name: 'metadata.write', required: false},
      {name: 'lyrics.write', required: false},
      {name: 'extensions.provide', scope: {contracts: ['bilimusic.content.browse']}}
    ],
    providers: [{id: 'songs', contract: 'bilimusic.content.browse', version: 1, title: '每日推荐'}],
    contributes: {
      commands: [
        {
          id: 'open',
          title: '每日推荐',
          placements: ['plugin.tools'],
          icon: {kind: 'plugin', id: 'entry'}
        }
      ],
      slots: [
        {
          id: 'daily',
          title: '每日推荐',
          placement: 'explore.cards',
          template: 'card',
          command: 'open',
          icon: {kind: 'plugin', id: 'entry'}
        }
      ],
      icons: [{id: 'entry', entry: 'icons/entry.json', name: 'main'}]
    }
  },
  marketplace: {
    name: '每日推荐',
    description:
      '查看网易云音乐每日推荐，匹配 B 站视频并播放、加入队列或保存到歌单；推荐诊断仅只读显示账号会员状态与曲目标记汇总，不保存原始响应。',
    category: 'recommendation',
    keywords: ['daily', 'netease', 'recommendation']
  },
  publish: {
    registryRepo: 'licpp/BiliMusic-Plugins'
  }
})
