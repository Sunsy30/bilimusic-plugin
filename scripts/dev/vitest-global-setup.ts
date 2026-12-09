import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const adapterDirectory = join(repoRoot, 'packages/vite-bmplugin')
const adapterTsc = join(adapterDirectory, 'node_modules/typescript/bin/tsc')
const rootTsc = join(repoRoot, 'node_modules/typescript/bin/tsc')

/**
 * `dist` is a single shared artifact: tests import the adapter by package name,
 * and the generated monorepo example spawns its own vitest run that reads the
 * same directory. Compiling it from several test `beforeAll` hooks lets tsc
 * emit into the same files in parallel, so a reader can catch a half-written
 * `errors.js` and fail with a bogus missing export. Build it once, serially,
 * before any test file starts; do not compile `dist` from a test file again.
 */
export function setup(): void {
  const tsc = existsSync(adapterTsc) ? adapterTsc : rootTsc
  execFileSync(process.execPath, [tsc, '-p', join(adapterDirectory, 'tsconfig.build.json')], {
    stdio: 'inherit'
  })
}
