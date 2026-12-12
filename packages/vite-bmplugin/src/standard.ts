import {existsSync} from 'node:fs'
import {mkdir, writeFile} from 'node:fs/promises'
import {isBuiltin} from 'node:module'
import {dirname, relative, resolve} from 'node:path'
import {build, type PluginOption} from 'vite'
import {LIMITS, validateManifestObject} from '@bilimusic/plugin-tools/core'
import type {PluginManifest} from './contract.js'
import {fail} from './errors.js'
import {expectUiEntry} from './validation.js'

const STANDARD_SUFFIXES = ['.ts', '.js', '.mjs', '.tsx', '.jsx'] as const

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
    fail(`No standard view module for ${targetLabel(target, ids)}: expected one of ${expected}`)
  fail(
    `Multiple standard view modules for ${targetLabel(target, ids)}: ${candidates
      .map(path => displayPath(root, path))
      .join(', ')}; keep exactly one`
  )
}

/** Compile a single module with only the host Preact core left external per standard UI realm. */
export async function buildStandardPages(
  root: string,
  outDir: string,
  manifest: PluginManifest,
  plugins?: () => PluginOption[],
  production = true
) {
  const targets = new Map<string, string[]>()
  for (const [index, view] of (manifest.contributes?.views ?? []).entries()) {
    if (view.renderer !== 'standard') continue
    const target = expectUiEntry(view.uiEntry, `manifest.contributes.views[${index}].uiEntry`)
    targets.set(target, [...(targets.get(target) ?? []), view.id])
  }
  if (!targets.size) return
  validateManifestObject(manifest)
  for (const [target, ids] of targets) {
    const entry = standardEntry(root, target, ids)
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
