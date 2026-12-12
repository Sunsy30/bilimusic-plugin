import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'
import {PLUGIN_ID} from './src/plugin.ts'

export default defineBmpluginConfig({
  manifest: {
    id: PLUGIN_ID,
    platforms: ['windows', 'macos', 'linux'],
    minAppVersion: '0.6.0',
    permissions: [{name: 'views.open', scope: {renderers: ['standard']}}],
    contributes: {
      views: [
        {
          id: 'settings',
          title: '知识库设置',
          presentation: 'page',
          renderer: 'standard',
          registration: 'settings',
          uiEntry: 'code/settings.js',
          components: ['Stack', 'Grid', 'Text', 'Input', 'Tabs', 'Button']
        }
      ]
    }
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
