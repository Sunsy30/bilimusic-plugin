import type {EncodedSourceMap} from '@jridgewell/gen-mapping'
import {decode, encode} from '@jridgewell/sourcemap-codec'
import {describe, expect, it} from 'vitest'
import {composeSourceMap, normalizeSourceMap} from './sourcemap.js'

const runtime = 'const page = 1\nexport default page\n'
const original = '// header\nconst page = 1\nexport default page\n'

describe('composeSourceMap', () => {
  it('maps generated code through the runtime map to the original module', () => {
    const runtimeMap: EncodedSourceMap = {
      version: 3,
      file: 'ui.tsx',
      names: [],
      sources: ['src/views/songs/ui.tsx'],
      sourcesContent: [original],
      mappings: encode([[[0, 0, 1, 0]], [[0, 0, 2, 0]]])
    }
    const chunkMap: EncodedSourceMap = {
      version: 3,
      file: 'view.js',
      names: [],
      sources: ['../src/views/songs/ui.tsx'],
      sourcesContent: [runtime],
      mappings: encode([[[0, 0, 0, 0]], [[0, 0, 1, 0]]])
    }
    const map = composeSourceMap(chunkMap, runtimeMap, {
      root: '/repo',
      outDir: 'dist',
      runtime,
      file: 'code/songs/ui.js'
    })
    expect(map.file).toBe('code/songs/ui.js')
    expect(map.sources).toEqual(['src/views/songs/ui.tsx'])
    expect(map.sourcesContent).toEqual([original])
    expect(decode(map.mappings)[0]?.[0]?.[2]).toBe(1)
    expect(decode(map.mappings)[1]?.[0]?.[2]).toBe(2)
  })

  it('keeps bundled sources inside the package root', () => {
    const chunkMap: EncodedSourceMap = {
      version: 3,
      file: 'view.js',
      names: [],
      sources: ['../src/views/songs/ui.tsx', '../../../../../node_modules/pkg/index.js'],
      sourcesContent: [runtime, 'export const pkg = 1\n'],
      mappings: encode([
        [
          [0, 0, 0, 0],
          [8, 1, 0, 0]
        ]
      ])
    }
    const runtimeMap: EncodedSourceMap = {
      version: 3,
      file: 'ui.tsx',
      names: [],
      sources: ['src/views/songs/ui.tsx'],
      sourcesContent: [original],
      mappings: encode([[[0, 0, 0, 0]]])
    }
    const map = composeSourceMap(chunkMap, runtimeMap, {
      root: '/repo',
      outDir: 'dist',
      runtime,
      file: 'code/songs/ui.js'
    })
    expect(map.sources).toContain('node_modules/pkg/index.js')
    expect(map.sources.every(source => source === null || (!source.startsWith('..') && !source.startsWith('/')))).toBe(
      true
    )
  })
})

describe('normalizeSourceMap', () => {
  it('makes Vite maps package-relative', () => {
    const map: EncodedSourceMap = {
      version: 3,
      file: 'main.js',
      names: [],
      sources: [
        '../../../../../src/main.ts',
        '../../../../../node_modules/pkg/index.js',
        '../../../../../../packages/plugin-ui/index.mjs'
      ],
      sourcesContent: ['main', 'pkg', 'ui'],
      mappings: encode([[[0, 0, 0, 0]], [[0, 1, 0, 0]], [[0, 2, 0, 0]]])
    }
    const normalized = normalizeSourceMap(map, {
      root: '/repo',
      outDir: 'dist/plugin/dev/build',
      mapFile: 'code/main.js.map'
    })
    expect(normalized.file).toBe('code/main.js')
    expect(normalized.sourceRoot).toBeUndefined()
    expect(normalized.sources).toEqual(['src/main.ts', 'node_modules/pkg/index.js', 'packages/plugin-ui/index.mjs'])
    expect(normalized.mappings).toBe(map.mappings)
    expect(normalized.sourcesContent).toEqual(map.sourcesContent)
  })
})
