import {defineConfig} from 'vite'
import {svelte} from '@sveltejs/vite-plugin-svelte'
import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  plugins: [
    svelte(),
    bilimusic({
      // Defaults: entry ./src/main.ts -> code/main.js, views under ./src/views.
      entry: './src/main.ts',
      views: './src/views'
    })
  ]
})
