import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'

interface PackageJson {
  name?: string
  license?: string
  engines?: {node?: string}
  repository?: {url?: string; directory?: string}
  bin?: Record<string, string>
}

interface Checks {
  validateFiles: (files: readonly string[]) => string[]
  validateMetadata: (
    packageJson: PackageJson,
    rootPackage: PackageJson,
    packageDirectory: string,
    relativeDirectory: string
  ) => string[]
}

const roots: string[] = []
const rootPackage: PackageJson = {
  repository: {url: 'git+https://github.com/SunSy/bilimusic-plugin.git'},
  engines: {node: '>=24 <25'}
}

async function loadChecks(): Promise<Checks> {
  return (await import(new URL('./check-package.mjs', import.meta.url).href)) as Checks
}

function packageJson(overrides: Partial<PackageJson> = {}): PackageJson {
  return {
    name: 'example',
    license: 'MIT',
    engines: {node: '>=24 <25'},
    repository: {url: 'git+https://github.com/SunSy/bilimusic-plugin.git', directory: 'packages/example'},
    bin: {example: './bin.js'},
    ...overrides
  }
}

async function packageDirectory(contents = '#!/usr/bin/env node\n'): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'check-package-'))
  roots.push(directory)
  await writeFile(join(directory, 'bin.js'), contents, 'utf8')
  return directory
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('package tarball contents', () => {
  it('accepts a whitelist with LICENSE, README and the client types', async () => {
    const {validateFiles} = await loadChecks()
    expect(
      validateFiles(['package.json', 'README.md', 'LICENSE', 'dist/index.js', 'dist/index.d.ts', 'client.d.ts'])
    ).toEqual([])
  })

  it('requires LICENSE and README.md', async () => {
    const {validateFiles} = await loadChecks()
    const problems = validateFiles(['package.json', 'dist/index.js'])
    expect(problems).toEqual(['tarball is missing license', 'tarball is missing readme.md'])
  })

  it('rejects sourcemaps of scripts and declarations', async () => {
    const {validateFiles} = await loadChecks()
    const problems = validateFiles(['README.md', 'LICENSE', 'dist/index.js.map', 'dist/index.d.ts.map'])
    expect(problems).toEqual([
      'tarball contains a sourcemap: dist/index.js.map',
      'tarball contains a sourcemap: dist/index.d.ts.map'
    ])
  })

  it('rejects bundled test files', async () => {
    const {validateFiles} = await loadChecks()
    const problems = validateFiles(['README.md', 'LICENSE', 'dist/helper.test.js', 'tests/helper.js'])
    expect(problems).toEqual([
      'tarball contains a test file: dist/helper.test.js',
      'tarball contains a test file: tests/helper.js'
    ])
  })
})

describe('package metadata', () => {
  it('accepts metadata that mirrors the monorepo', async () => {
    const {validateMetadata} = await loadChecks()
    expect(validateMetadata(packageJson(), rootPackage, await packageDirectory(), 'packages/example')).toEqual([])
  })

  it('rejects license, engine and repository drift', async () => {
    const {validateMetadata} = await loadChecks()
    const problems = validateMetadata(
      packageJson({
        license: 'Apache-2.0',
        engines: {node: '>=20'},
        repository: {url: 'git+https://example.com/fork.git', directory: 'elsewhere'}
      }),
      rootPackage,
      await packageDirectory(),
      'packages/example'
    )
    expect(problems).toEqual([
      'license is Apache-2.0; expected MIT',
      'engines.node is >=20; expected >=24 <25',
      'repository.url does not point at this monorepo',
      'repository.directory is elsewhere; expected packages/example'
    ])
  })

  it('rejects bin targets that are missing or have no shebang', async () => {
    const {validateMetadata} = await loadChecks()
    const directory = await packageDirectory('#!/usr/bin/env node\n')
    await writeFile(join(directory, 'plain.js'), 'console.log(1)\n', 'utf8')
    const missing = validateMetadata(
      packageJson({bin: {example: './missing.js'}}),
      rootPackage,
      directory,
      'packages/example'
    )
    expect(missing).toEqual(['bin example points at a missing file: ./missing.js'])
    const noShebang = validateMetadata(
      packageJson({bin: {example: './plain.js'}}),
      rootPackage,
      directory,
      'packages/example'
    )
    expect(noShebang).toEqual(['bin example target ./plain.js has no shebang'])
  })
})
