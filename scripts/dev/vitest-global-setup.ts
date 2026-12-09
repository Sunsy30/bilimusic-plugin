import {execFileSync} from 'node:child_process'
import {existsSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'

const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const adapterTsc = join(repoRoot, 'packages/vite-bmplugin/node_modules/typescript/bin/tsc')

/** Packages whose dist is shared by tests and spawned test processes. */
const builds = [
  // The adapter's published build script uses TypeScript 6; FTS uses the
  // monorepo TS 7 (tsgo), matching its package build script.
  {
    directory: 'packages/vite-bmplugin',
    compiler: existsSync(adapterTsc) ? adapterTsc : join(repoRoot, 'node_modules/typescript/bin/tsc')
  },
  {directory: 'packages/fts', compiler: join(repoRoot, 'node_modules/tsgo/bin/tsc')}
]

/**
 * Each package's `dist` is a single shared artifact: tests import it by package
 * name, and the generated monorepo example spawns its own vitest run that reads
 * the same directory. Compiling from several test `beforeAll` hooks lets tsc
 * emit into the same files in parallel, so a reader can catch a half-written
 * module and fail with a bogus missing export. Build each package once,
 * serially, before any test file starts; do not compile `dist` from a test file
 * again.
 */
export function setup(): void {
  for (const build of builds) {
    const packageDirectory = join(repoRoot, build.directory)
    execFileSync(process.execPath, [build.compiler, '-p', join(packageDirectory, 'tsconfig.build.json')], {
      stdio: 'inherit'
    })
  }
}
