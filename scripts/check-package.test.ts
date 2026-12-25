import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {publicPackages, validateFiles, validateMetadata, validateReadme} from './check-package.js'

interface PackageJson {
  name?: string
  license?: string
  engines?: {node?: string}
  repository?: {url?: string; directory?: string}
  bin?: Record<string, string>
}

const roots: string[] = []
const rootPackage: PackageJson = {
  repository: {url: 'git+https://github.com/SunSy/bilimusic-plugin.git'},
  engines: {node: '>=22.18'}
}

function packageJson(overrides: Partial<PackageJson> = {}): PackageJson {
  return {
    name: 'example',
    license: 'MIT',
    engines: {node: '>=22.18'},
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
  it('accepts a whitelist with LICENSE, README and the client types', () => {
    expect(
      validateFiles(['package.json', 'README.md', 'LICENSE', 'dist/index.js', 'dist/index.d.ts', 'client.d.ts'])
    ).toEqual([])
  })

  it('requires LICENSE and README.md', () => {
    const problems = validateFiles(['package.json', 'dist/index.js'])
    expect(problems).toEqual(['tarball is missing license', 'tarball is missing readme.md'])
  })

  it('rejects sourcemaps of scripts and declarations', () => {
    const problems = validateFiles(['README.md', 'LICENSE', 'dist/index.js.map', 'dist/index.d.ts.map'])
    expect(problems).toEqual([
      'tarball contains a sourcemap: dist/index.js.map',
      'tarball contains a sourcemap: dist/index.d.ts.map'
    ])
  })

  it('rejects bundled test files', () => {
    const problems = validateFiles(['README.md', 'LICENSE', 'dist/helper.test.js', 'tests/helper.js'])
    expect(problems).toEqual([
      'tarball contains a test file: dist/helper.test.js',
      'tarball contains a test file: tests/helper.js'
    ])
  })
})

describe('non-published directories', () => {
  it('rejects fixtures, bench and scripts even when they are whitelisted', () => {
    const problems = validateFiles([
      'README.md',
      'LICENSE',
      'dist/index.js',
      'fixtures/reference-tracks-3k/documents.no-lyrics.jsonl',
      'bench/run.js',
      'scripts/generate.ts'
    ])
    expect(problems).toEqual([
      'tarball contains a non-published directory: fixtures/reference-tracks-3k/documents.no-lyrics.jsonl',
      'tarball contains a non-published directory: bench/run.js',
      'tarball contains a non-published directory: scripts/generate.ts'
    ])
  })
})

describe('package README placeholders', () => {
  it('accepts placeholder URLs and version examples', () => {
    expect(validateReadme('"bmfts": "{{release-url}}"\n"bmfts": "^{{version}}"')).toEqual([])
  })

  it('accepts angle-bracket versions in hand-written examples', () => {
    expect(
      validateReadme('https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-v<版本>/bmfts-<版本>.tgz')
    ).toEqual([])
  })

  it('rejects a rendered Release URL that was committed by mistake', () => {
    const readme =
      'ok\n"bmfts": "https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-v0.3.1/bmfts-0.3.1.tgz"'
    expect(validateReadme(readme)).toEqual([
      'README.md line 2 contains a rendered Release URL: /releases/download/bmfts-v0.3.1/'
    ])
  })
})

describe('public package discovery', () => {
  it('keeps packages without a name so the checker can report them', async () => {
    const root = await mkdtemp(join(tmpdir(), 'check-package-root-'))
    roots.push(root)
    await mkdir(join(root, 'packages/unnamed'), {recursive: true})
    await writeFile(join(root, 'packages/unnamed/package.json'), '{}', 'utf8')
    await mkdir(join(root, 'packages/private'), {recursive: true})
    await writeFile(join(root, 'packages/private/package.json'), '{"name": "hidden", "private": true}', 'utf8')

    const packages = publicPackages(root)
    expect(packages.map(entry => entry.directory)).toEqual(['unnamed'])
    expect(packages[0]?.packageJson.name).toBeUndefined()
  })
})

describe('package metadata', () => {
  it('accepts metadata that mirrors the monorepo', async () => {
    expect(validateMetadata(packageJson(), rootPackage, await packageDirectory(), 'packages/example')).toEqual([])
  })

  it('rejects license, engine and repository drift', async () => {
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
      'engines.node is >=20; expected >=22.18',
      'repository.url does not point at this monorepo',
      'repository.directory is elsewhere; expected packages/example'
    ])
  })

  it('rejects bin targets that are missing or have no shebang', async () => {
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
