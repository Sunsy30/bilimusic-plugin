import {dirname, isAbsolute, relative, resolve} from 'node:path'
import {GenMapping, addSegment, setSourceContent, toEncodedMap} from '@jridgewell/gen-mapping'
import type {EncodedSourceMap} from '@jridgewell/gen-mapping'
import {TraceMap, eachMapping, sourceContentFor, traceSegment} from '@jridgewell/trace-mapping'

/** Inputs for composing the nested build's source map with the runtime map. */
export interface ComposeSourceMapOptions {
  /** Plugin project root; generated sources are reported relative to it. */
  root: string
  /** Output directory of the nested build, used to resolve its relative sources. */
  outDir: string
  /** Runtime text served in place of the merged view module. */
  runtime: string
  /** Final package path of the emitted page, e.g. `code/settings/ui.js`. */
  file: string
}

function pathKey(path: string): string {
  return path.replaceAll('\\', '/')
}

/** Trims a source to a `/` separated path that stays inside the package root. */
function packageSource(source: string, root: string, base: string): string {
  const absolute = isAbsolute(source) ? source : resolve(base, source)
  const local = pathKey(relative(root, absolute))
  if (local.length > 0 && !local.startsWith('../') && local !== '..' && !isAbsolute(local)) return local
  const modules = pathKey(source).lastIndexOf('/node_modules/')
  if (modules !== -1) return 'node_modules/' + pathKey(source).slice(modules + '/node_modules/'.length)
  return pathKey(source)
    .replace(/^(?:\.\.\/)+/u, '')
    .replace(/^\.\//u, '')
}

/** Returns the content of a line in a source, or undefined when it does not exist. */
function lineLength(content: string | undefined, line: number): number | undefined {
  if (content === undefined) return undefined
  const lines = content.split('\n')
  return lines[line]?.length
}

/** Adds a mapped segment, tolerating maps without names. */
function addMapping(
  map: GenMapping,
  generatedLine: number,
  generatedColumn: number,
  source: string,
  sourceLine: number,
  sourceColumn: number,
  name: string | null
): void {
  if (name === null) addSegment(map, generatedLine, generatedColumn, source, sourceLine, sourceColumn)
  else addSegment(map, generatedLine, generatedColumn, source, sourceLine, sourceColumn, name)
}

/**
 * Composes the nested build's map (output -> assembled runtime) with the
 * extraction map (assembled runtime -> original merged module), so stack
 * traces resolve to the plugin's own sources instead of generated code.
 */
export function composeSourceMap(
  chunkMap: EncodedSourceMap,
  runtimeMap: EncodedSourceMap,
  options: ComposeSourceMapOptions
): EncodedSourceMap {
  const chunk = new TraceMap(chunkMap)
  const runtime = new TraceMap(runtimeMap)
  const map = new GenMapping({file: options.file})
  const contents = new Map<string, string | null>()
  const runtimeSources = new Set<string>()
  for (const source of chunk.sources) {
    if (source === null) continue
    const content = sourceContentFor(chunk, source)
    if (content !== null && content.length === options.runtime.length && content.startsWith(options.runtime))
      runtimeSources.add(source)
  }
  eachMapping(chunk, mapping => {
    const {generatedLine, generatedColumn} = mapping
    if (mapping.source === null) {
      addSegment(map, generatedLine - 1, generatedColumn)
      return
    }
    const {source, originalLine, originalColumn, name} = mapping
    const content = sourceContentFor(chunk, source)
    if (runtimeSources.has(source)) {
      const segment = traceSegment(runtime, originalLine - 1, originalColumn)
      if (segment === null || segment.length === 1) {
        addSegment(map, generatedLine - 1, generatedColumn)
        return
      }
      const [, sourceIndex, sourceLine, sourceColumn] = segment as [number, number, number, number]
      const original = runtime.sources[sourceIndex] ?? null
      const originalContent = runtime.sourcesContent?.[sourceIndex] ?? null
      if (original === null) {
        addSegment(map, generatedLine - 1, generatedColumn)
        return
      }
      // Runtime slices are copied verbatim, so keep the offset into the line.
      const delta = originalColumn - segment[0]
      const length = lineLength(originalContent ?? undefined, sourceLine)
      const column =
        delta > 0 && (length === undefined || sourceColumn + delta <= length) ? sourceColumn + delta : sourceColumn
      if (!contents.has(original)) {
        contents.set(original, originalContent)
        setSourceContent(map, original, originalContent)
      }
      addMapping(map, generatedLine - 1, generatedColumn, original, sourceLine, column, name)
      return
    }
    const normalized = packageSource(source, options.root, resolve(options.root, options.outDir))
    if (!contents.has(normalized)) {
      contents.set(normalized, content)
      setSourceContent(map, normalized, content)
    }
    addMapping(map, generatedLine - 1, generatedColumn, normalized, originalLine - 1, originalColumn, name)
  })
  return toEncodedMap(map)
}

/** Inputs for making a Vite-built map package-relative. */
export interface NormalizeSourceMapOptions {
  /** Plugin project root; generated sources are reported relative to it. */
  root: string
  /** Build output directory, relative to the root. */
  outDir: string
  /** Map path relative to the output directory, e.g. `code/main.js.map`. */
  mapFile: string
}

/**
 * Rewrites a Vite-written map so the host can load it from the package: the
 * `file` field points at the emitted module and sources stop escaping the
 * package root. Mappings and content stay untouched.
 */
export function normalizeSourceMap(map: EncodedSourceMap, options: NormalizeSourceMapOptions): EncodedSourceMap {
  const base = dirname(resolve(options.root, options.outDir, options.mapFile))
  const sources = map.sources.map(source => (source === null ? source : packageSource(source, options.root, base)))
  return {
    ...map,
    file: options.mapFile.replace(/\.map$/u, ''),
    sourceRoot: undefined,
    sources
  }
}
