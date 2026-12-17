import {mkdir, writeFile} from 'node:fs/promises'
import {isBuiltin} from 'node:module'
import {basename, dirname, resolve} from 'node:path'
import {fileURLToPath} from 'node:url'
import {build, type PluginOption} from 'vite'
import type {EncodedSourceMap} from '@jridgewell/gen-mapping'
import {LIMITS, validateManifestObject} from '@bilimusic/plugin-tools/core'
import type {PluginManifest} from './contract.js'
import {fail} from './errors.js'
import type {StandardPage} from './manifest/discover.js'
import {composeSourceMap} from './sourcemap.js'
import {expectUiEntry} from './validation.js'

function pathKey(path: string): string {
  return path.replaceAll('\\', '/')
}

function moduleId(id: string): string {
  const query = id.indexOf('?')
  return pathKey(query === -1 ? id : id.slice(0, query))
}

const PREACT_RUNTIME_MODULES = new Set(['preact/hooks', 'preact/jsx-runtime', 'preact/jsx-dev-runtime'])
const preactRuntimeFiles = new Map<string, string>()

/** Resolves supported Preact subpaths from the adapter's own exact Preact dependency. */
function resolveStandardPreact(id: string): string | undefined {
  const specifier = moduleId(id)
  if (!specifier.startsWith('preact/')) return undefined
  if (!PREACT_RUNTIME_MODULES.has(specifier))
    fail(
      `Standard views cannot import ${specifier}; supported Preact modules are preact, preact/hooks, preact/jsx-runtime and preact/jsx-dev-runtime`
    )
  let file = preactRuntimeFiles.get(specifier)
  if (file === undefined) {
    file = fileURLToPath(import.meta.resolve(specifier))
    preactRuntimeFiles.set(specifier, file)
  }
  return file + id.slice(specifier.length)
}

function targetLabel(target: string, ids: readonly string[]): string {
  const names = ids.map(id => JSON.stringify(id)).join(', ')
  return `${ids.length === 1 ? 'view' : 'views'} ${names} (${target})`
}

/** Inputs for the nested standard UI build. */
export interface StandardBuildOptions {
  /** Discovered merged `ui.*` pages, keyed by their manifest `uiEntry`. */
  pages?: readonly StandardPage[]
  /** Extra Vite plugins applied to each standard page build. */
  plugins?: () => PluginOption[]
  /** Minify the emitted page. Defaults to true. */
  production?: boolean
  /** Emit a `.map` next to each page. Defaults to false. */
  sourcemap?: boolean
}

interface StandardOutputFile {
  type: 'chunk' | 'asset'
  fileName: string
}

interface StandardChunk {
  type: 'chunk'
  imports: readonly string[]
  dynamicImports: readonly string[]
  exports: readonly string[]
  code: string
  map: {toString(): string} | null
}

/** Validates the nested build output and returns its single ES module chunk. */
function standardChunk(files: readonly StandardOutputFile[], sourcemap: boolean, target: string): StandardChunk {
  const chunks = files.filter(file => file.type === 'chunk') as unknown as StandardChunk[]
  const extra = files.filter(file => file.type !== 'chunk' && !(sourcemap && file.fileName.endsWith('.map')))
  if (chunks.length !== 1 || extra.length > 0)
    fail('Standard UI must emit one ES module with a default export: ' + target)
  const chunk = chunks[0]
  if (
    chunk === undefined ||
    chunk.imports.some(name => name !== 'preact') ||
    chunk.dynamicImports.length > 0 ||
    !chunk.exports.includes('default')
  )
    fail('Standard UI must emit one ES module with a default export: ' + target)
  return chunk
}

/** Drops the nested build's own sourceMappingURL so ours can point at the packaged map. */
function stripSourceMappingURL(code: string): string {
  const lines = code.split('\n')
  while (lines.at(-1)?.startsWith('//# sourceMappingURL=') === true) lines.pop()
  return lines.join('\n')
}

/** Compile a single module with only the host Preact core left external per standard UI realm. */
export async function buildStandardPages(
  root: string,
  outDir: string,
  manifest: PluginManifest,
  options: StandardBuildOptions = {}
) {
  const {pages = [], plugins, production = true, sourcemap = false} = options
  const targets = new Map<string, string[]>()
  for (const [index, view] of (manifest.contributes?.views ?? []).entries()) {
    if (view.renderer !== 'standard') continue
    const target = expectUiEntry(view.uiEntry, `manifest.contributes.views[${index}].uiEntry`)
    targets.set(target, [...(targets.get(target) ?? []), view.id])
  }
  if (!targets.size) return
  validateManifestObject(manifest)
  const pagesByEntry = new Map(pages.map(page => [pathKey(page.uiEntry), page]))
  for (const [target, ids] of targets) {
    const page = pagesByEntry.get(pathKey(target))
    if (page === undefined)
      fail(
        `No discovered standard view page for ${targetLabel(target, ids)}; place the source at src/views/<id>/ui.* or src/views/<id>.tsx`
      )
    await buildStandardPage(root, outDir, target, page, {production, sourcemap, plugins})
  }
}

interface StandardPageBuildOptions {
  production: boolean
  sourcemap: boolean
  plugins?: () => PluginOption[]
}

/** Builds one discovered standard UI module into its manifest `uiEntry`. */
async function buildStandardPage(
  root: string,
  outDir: string,
  target: string,
  page: StandardPage,
  options: StandardPageBuildOptions
): Promise<void> {
  const {production, sourcemap, plugins} = options
  const entry = page.source
  const runtime = page.runtime
  const runtimeMap = page.runtimeMap
  const runtimeId = pathKey(entry)
  const result = await build({
    root,
    configFile: false,
    publicDir: false,
    logLevel: 'error',
    envFile: false,
    // Library mode otherwise preserves this Node expression in Vue's runtime.
    define: {'process.env.NODE_ENV': JSON.stringify('production')},
    oxc: {jsx: {runtime: 'automatic', importSource: 'preact'}},
    plugins: [
      {
        name: 'bilimusic:standard',
        enforce: 'pre',
        resolveId(id) {
          if (isBuiltin(id) || id.startsWith('node:') || /^@bilimusic\/plugin-sdk(?:\/|$)/.test(id))
            fail('Standard views cannot load ' + id + '; use a backend action')
          return resolveStandardPreact(id)
        }
      },
      {
        name: 'bilimusic:standard-runtime',
        enforce: 'pre' as const,
        load(id: string) {
          if (moduleId(id) !== runtimeId) return undefined
          return runtime
        }
      },
      ...(plugins?.() ?? [])
    ],
    build: {
      target: 'es2022',
      write: false,
      emptyOutDir: false,
      outDir,
      sourcemap,
      lib: {entry, formats: ['es'], fileName: 'view'},
      rolldownOptions: {
        external: ['preact'],
        output: {
          codeSplitting: false,
          // The nested build has its own config, and Vite's lib-mode Oxc pass keeps
          // module-path comments that embed the build machine's paths; run the full
          // rolldown minifier instead.
          minify: production
        }
      }
    }
  })
  const outputs = Array.isArray(result) ? result : [result]
  const files = outputs.flatMap(output => ('output' in output ? output.output : [])) as StandardOutputFile[]
  const chunk = standardChunk(files, sourcemap, target)
  if (Buffer.byteLength(chunk.code) > LIMITS.entrySource) fail('Standard UI exceeds the runtime source limit')
  const dest = resolve(root, outDir, target)
  await mkdir(dirname(dest), {recursive: true})
  let code = chunk.code
  if (sourcemap) {
    if (chunk.map === null) fail('Standard UI source map was not generated: ' + target)
    const chunkMap = JSON.parse(chunk.map.toString()) as EncodedSourceMap
    const map = composeSourceMap(chunkMap, runtimeMap, {root, outDir, runtime, file: target})
    const mapName = `${basename(dest)}.map`
    await writeFile(`${dest}.map`, JSON.stringify(map))
    code = stripSourceMappingURL(code)
    code += `\n//# sourceMappingURL=${mapName}\n`
  }
  await writeFile(dest, code)
}
