import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'
import {PLUGIN_ID} from './src/plugin.ts'

export default defineBmpluginConfig({
  manifest: {
    id: PLUGIN_ID,
    platforms: ['windows', 'macos', 'linux'],
    minAppVersion: '0.6.2',
    permissions: [
      {name: 'views.open', scope: {renderers: ['standard']}},
      {name: 'storage.blob'},
      {name: 'files.read'},
      // The host still gates the MCP service off. Keeping the permission
      // optional lets bmknow install and activate, and `main.ts` registers the
      // tools only when the host reports the capability as available.
      {name: 'mcp.serve', required: false}
    ]
  },
  marketplace: {
    name: 'bmknow',
    description: '配置本地笔记与 HTTPS 文档来源，按块切分知识内容。',
    category: 'tool',
    keywords: ['knowledge', 'settings']
  },
  publish: {
    registryRepo: 'licpp/BiliMusic-Plugins'
  }
})
