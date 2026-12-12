import {defineConfig} from 'vite'
import {bilimusic} from '@bilimusic/vite-bmplugin'

export default defineConfig({
  plugins: [
    bilimusic({
      entry: './src/main.ts'
    })
  ]
})
