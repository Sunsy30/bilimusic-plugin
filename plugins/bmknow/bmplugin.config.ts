import {defineBmpluginConfig} from '@bilimusic/vite-bmplugin/config'

export default defineBmpluginConfig({
  manifest: {
    id: 'bilimusic.bmknow',
    platforms: ['windows', 'macos', 'linux'],
    permissions: ['views.open']
  },
  marketplace: {
    name: 'bmknow',
    description: '知识库来源与分块配置骨架，用于后续接入索引与工具面。',
    category: 'tool',
    keywords: ['knowledge', 'settings']
  }
})
