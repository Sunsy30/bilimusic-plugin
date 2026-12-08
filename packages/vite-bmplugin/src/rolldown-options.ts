import {isDeepStrictEqual} from 'node:util'
import type {UserConfig} from 'vite'
import {fail} from './errors.js'

type BuildOptions = NonNullable<UserConfig['build']>
export type PluginRolldownOptions = NonNullable<BuildOptions['rolldownOptions']>

type PlainOptions = Record<string, unknown>

const ROLLDOWN_PATH = 'build.rolldownOptions'
const OUTPUT_PATH = `${ROLLDOWN_PATH}.output`

/**
 * Reads the options an author configured in vite.config.ts.
 *
 * Vite 8 renamed `build.rollupOptions` to `build.rolldownOptions` and keeps the
 * old name as a compat alias. The alias is read dynamically so the adapter
 * supports both spellings without a deprecated static property access.
 */
function authorOptions(build: BuildOptions | undefined): PlainOptions | undefined {
  if (build === undefined) return undefined
  const modern: unknown = build.rolldownOptions
  const legacy: unknown = Reflect.get(build, 'rollupOptions')
  if (modern !== undefined && legacy !== undefined && modern !== legacy) {
    fail('Use either build.rolldownOptions or the deprecated build.rollupOptions, not both')
  }
  const options = modern ?? legacy
  if (options === undefined) return undefined
  if (typeof options !== 'object' || options === null || Array.isArray(options)) {
    fail(`${ROLLDOWN_PATH} must be an object`)
  }
  return options as PlainOptions
}

function authorOutput(options: PlainOptions | undefined): PlainOptions | undefined {
  const output = options?.output
  if (output === undefined) return undefined
  if (typeof output !== 'object' || output === null || Array.isArray(output)) {
    fail(`${OUTPUT_PATH} must be a single object because a plugin ships one bundle`)
  }
  return output as PlainOptions
}

function assertFixed(options: PlainOptions, key: string, expected: unknown, path: string): void {
  const actual = options[key]
  if (actual === undefined || isDeepStrictEqual(actual, expected)) return
  fail(`${path}.${key} is fixed by bilimusic; remove it from vite.config.ts`)
}

/**
 * A manifest-only plugin has no entry module, so author rolldown options would
 * be merged into the virtual in-memory entry instead of describing real code.
 */
export function assertNoAuthorRolldownOptions(build: BuildOptions | undefined): void {
  if (authorOptions(build) !== undefined) {
    fail('build.rolldownOptions has no effect when the plugin has no entry; remove it from vite.config.ts')
  }
}

/**
 * Builds the rolldown options that keep the plugin entry contract intact.
 *
 * Author options that do not touch the fixed fields are kept in the returned
 * options; the adapter only rejects values it has to override. The result is
 * scoped to the `client` environment, so views never inherit it.
 */
export function pluginRolldownOptions(
  build: BuildOptions | undefined,
  entry: string,
  external: (id: string) => boolean
): PluginRolldownOptions {
  const options = authorOptions(build) ?? {}
  assertFixed(options, 'input', {'code/main': entry}, ROLLDOWN_PATH)
  assertFixed(options, 'external', external, ROLLDOWN_PATH)
  assertFixed(options, 'preserveEntrySignatures', 'strict', ROLLDOWN_PATH)
  const output = authorOutput(options) ?? {}
  assertFixed(output, 'format', 'es', OUTPUT_PATH)
  assertFixed(output, 'codeSplitting', false, OUTPUT_PATH)
  assertFixed(output, 'entryFileNames', 'code/main.js', OUTPUT_PATH)
  assertFixed(output, 'assetFileNames', 'assets/[name][extname]', OUTPUT_PATH)
  return {
    ...options,
    input: {'code/main': entry},
    external,
    preserveEntrySignatures: 'strict',
    output: {
      ...output,
      format: 'es',
      codeSplitting: false,
      entryFileNames: 'code/main.js',
      assetFileNames: 'assets/[name][extname]'
    }
  }
}
