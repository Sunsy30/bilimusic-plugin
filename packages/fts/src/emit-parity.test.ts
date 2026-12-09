import {execFileSync} from 'node:child_process'
import {mkdtemp, readdir, readFile, rm} from 'node:fs/promises'
import {join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterAll, describe, expect, it} from 'vitest'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
const typescript = join(repoRoot, 'node_modules/typescript/bin/tsc')
const tsgo = join(repoRoot, 'node_modules/tsgo/bin/tsc')
const config = join(packageRoot, 'tsconfig.build.json')
const roots: string[] = []

async function emit(compiler: string): Promise<string> {
  const outDir = await mkdtemp(join(packageRoot, '.tmp-fts-emit-'))
  roots.push(outDir)
  execFileSync(process.execPath, [compiler, '-p', config, '--outDir', outDir], {stdio: 'pipe'})
  return outDir
}

async function declarations(directory: string): Promise<Map<string, string>> {
  const files = new Map<string, string>()
  async function walk(current: string): Promise<void> {
    for (const entry of await readdir(current, {withFileTypes: true})) {
      const path = join(current, entry.name)
      if (entry.isDirectory()) await walk(path)
      else if (entry.name.endsWith('.d.ts')) {
        // Compare text with whitespace normalized so formatting differences do
        // not hide or fake a semantic declaration change.
        files.set(relative(directory, path), (await readFile(path, 'utf8')).replace(/\s+/gu, ' ').trim())
      }
    }
  }
  await walk(directory)
  return files
}

afterAll(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('declaration emit', () => {
  // The package builds with the monorepo TS 7 (tsgo) at the user's request;
  // this keeps the published declarations honest against the pinned TS 6.
  it('matches the pinned TypeScript declaration output', async () => {
    const [fromSix, fromTsgo] = await Promise.all([emit(typescript), emit(tsgo)])
    const six = await declarations(fromSix)
    const seven = await declarations(fromTsgo)
    expect([...seven.keys()].sort((left, right) => left.localeCompare(right))).toEqual(
      [...six.keys()].sort((left, right) => left.localeCompare(right))
    )
    expect(seven).toEqual(six)
  }, 120_000)
})
