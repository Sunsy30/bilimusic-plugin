import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {isBuiltin} from 'node:module'
import {dirname, relative, resolve} from 'node:path'
import {build, type PluginOption} from 'vite'
import {LIMITS, validateManifestObject} from '@bilimusic/plugin-tools/core'
import type {PluginManifest} from './contract.js'
import {fail} from './errors.js'
import type {StandardPage} from './manifest/discover.js'
import {expectUiEntry} from './validation.js'

const STANDARD_SUFFIXES = ['.ts', '.js', '.mjs', '.tsx', '.jsx'] as const

function pathKey(path: string): string {
  return path.replaceAll('\\', '/')
}

function moduleId(id: string): string {
  const query = id.indexOf('?')
  return pathKey(query === -1 ? id : id.slice(0, query))
}

function targetLabel(target: string, ids: readonly string[]): string {
  const names = ids.map(id => JSON.stringify(id)).join(', ')
  return `${ids.length === 1 ? 'view' : 'views'} ${names} (${target})`
}

function displayPath(root: string, path: string): string {
  return relative(root, path).replaceAll('\\', '/')
}

function standardEntry(root: string, target: string, ids: readonly string[]): string {
  const stem = target.slice('code/'.length, -3)
  const source = resolve(root, 'src/ui', stem)
  const candidates = STANDARD_SUFFIXES.map(suffix => source + suffix).filter(path => existsSync(path))
  const [entry, ...rest] = candidates
  if (entry !== undefined && rest.length === 0) return entry
  const expected = STANDARD_SUFFIXES.map(suffix => `src/ui/${stem}${suffix}`).join(', ')
  if (candidates.length === 0)
    fail(
      `No standard view module for ${targetLabel(target, ids)}: expected one of ${expected}, or a discovered src/views/<id>/ui.* page whose uiEntry is ${target}`
    )
  fail(
    `Multiple standard view modules for ${targetLabel(target, ids)}: ${candidates
      .map(path => displayPath(root, path))
      .join(', ')}; keep exactly one`
  )
}

/** Inputs for the nested standard UI build. */
export interface StandardBuildOptions {
  /** Discovered merged `ui.*` pages, keyed by their manifest `uiEntry`. */
  pages?: readonly StandardPage[]
  /** Extra Vite plugins applied to each standard page build. */
  plugins?: () => PluginOption[]
  /** Minify the emitted page. Defaults to true. */
  production?: boolean
}

/** Compile a single module with only the host Preact core left external per standard UI realm. */
export async function buildStandardPages(
  root: string,
  outDir: string,
  manifest: PluginManifest,
  options: StandardBuildOptions = {}
) {
  const {pages = [], plugins, production = true} = options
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
    const entry = page?.source ?? standardEntry(root, target, ids)
    const runtime = page?.runtime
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
          }
        },
        ...(runtime === undefined
          ? []
          : [
              {
                name: 'bilimusic:standard-runtime',
                enforce: 'pre' as const,
                load(id: string) {
                  if (moduleId(id) === runtimeId) return runtime
                }
              }
            ]),
        ...(plugins?.() ?? [])
      ],
      build: {
        target: 'es2022',
        write: false,
        emptyOutDir: false,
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
    const files = outputs.flatMap(output => ('output' in output ? output.output : []))
    const chunk = files[0]
    if (
      files.length !== 1 ||
      chunk?.type !== 'chunk' ||
      chunk.imports.some(name => name !== 'preact') ||
      chunk.dynamicImports.length ||
      !chunk.exports.includes('default')
    )
      fail('Standard UI must emit one ES module with a default export: ' + target)
    if (Buffer.byteLength(chunk.code) > LIMITS.entrySource) fail('Standard UI exceeds the runtime source limit')
    const dest = resolve(root, outDir, target)
    await mkdir(dirname(dest), {recursive: true})
    await writeFile(dest, chunk.code)
  }
}
