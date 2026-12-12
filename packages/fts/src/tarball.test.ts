import {spawnSync} from 'node:child_process'
import {existsSync, readFileSync} from 'node:fs'
import {cp, mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {dirname, join, relative} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, describe, expect, it} from 'vitest'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
// Consumers are most likely on the pinned TypeScript 6, so check with it.
const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
const require = createRequire(join(packageRoot, 'package.json'))
const roots: string[] = []

interface PackResult {
  filename?: string
  files?: {path: string}[]
}

function run(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, {cwd, encoding: 'utf8', shell: process.platform === 'win32'})
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail.length > 0 ? ': ' + detail : ''}`)
  }
  return result.stdout
}

function pack(directory: string, destination: string): PackResult {
  const packed = JSON.parse(
    run('npm', ['pack', '--json', '--silent', '--pack-destination', destination], directory)
  ) as PackResult[]
  const result = packed[0]
  if (result === undefined) throw new Error(`npm pack produced no result in ${directory}`)
  return result
}

function packageDirectory(name: string, entry: string): string {
  let directory = dirname(entry)
  while (true) {
    const manifestPath = join(directory, 'package.json')
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {name?: string}
      if (manifest.name === name) return directory
    }
    const parent = dirname(directory)
    if (parent === directory) throw new Error(`cannot find the package root for ${name}`)
    directory = parent
  }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('published package', () => {
  it('installs from the tarball and type-checks every public export', async () => {
    const packDirectory = await mkdtemp(join(packageRoot, '.tmp-fts-pack-'))
    roots.push(packDirectory)
    const packed = pack(packageRoot, packDirectory)
    const filename = packed.filename
    expect(filename).toBeDefined()
    const packedPaths = (packed.files ?? []).map(file => file.path)
    expect(packedPaths).toContain('contracts/proto/bmfts/v1/envelope.proto')
    expect(packedPaths).toContain('dist/gen/bmfts/v1/envelope_pb.js')
    expect((await readdir(packDirectory)).filter(file => file.endsWith('.tgz'))).toHaveLength(1)

    // A fresh CI runner has an empty npm cache, so the runtime dependency is
    // provided as a local tarball. npm still has to satisfy the dependency
    // range declared by bmfts, so a wrong or missing range fails here.
    // npm 11 crashes ("Exit handler never called!") when packing a package
    // inside pnpm's node_modules/.pnpm store, so pack a staging copy instead.
    const protobufSource = packageDirectory('@bufbuild/protobuf', require.resolve('@bufbuild/protobuf'))
    const protobufStage = join(packDirectory, 'protobuf')
    await cp(protobufSource, protobufStage, {recursive: true})
    const protobuf = pack(protobufStage, packDirectory)
    const protobufFilename = protobuf.filename
    expect(protobufFilename).toBeDefined()
    expect((await readdir(packDirectory)).filter(file => file.endsWith('.tgz'))).toHaveLength(2)

    const project = await mkdtemp(join(packageRoot, '.tmp-fts-consumer-'))
    roots.push(project)
    const protobufTarball = relative(project, join(packDirectory, protobufFilename ?? ''))
      .split('\\')
      .join('/')
    await writeFile(
      join(project, 'package.json'),
      JSON.stringify({
        name: 'fts-consumer',
        version: '1.0.0',
        private: true,
        type: 'module',
        dependencies: {'@bufbuild/protobuf': `file:${protobufTarball}`}
      }),
      'utf8'
    )
    await writeFile(
      join(project, 'tsconfig.json'),
      JSON.stringify({
        compilerOptions: {
          target: 'ES2023',
          module: 'NodeNext',
          moduleResolution: 'NodeNext',
          strict: true,
          noEmit: true,
          skipLibCheck: true,
          types: []
        },
        include: ['main.ts']
      }),
      'utf8'
    )
    await writeFile(
      join(project, 'main.ts'),
      `import {
  computeConfigHash,
  FTS_ERROR_CODES,
  normalizeFtsConfig,
  type FtsConfig,
  type FtsDocument,
  type FtsEngine,
  type FtsError,
  type FtsErrorCode,
  type NormalizedFtsConfig
} from '@sunsy30-repo/bmfts'
import type {FtsFormat, FtsHit, FtsStats, IndexDescriptor, IndexEntry, IndexStore, IndexStoreCapabilities} from '@sunsy30-repo/bmfts'
import type {SearchRequest, SearchResponse, Tokenizer, TokenizerId} from '@sunsy30-repo/bmfts'
import {IndexEnvelopeSchema} from '@sunsy30-repo/bmfts/envelope'

export type PublicTypes = [
  FtsConfig,
  FtsDocument,
  FtsEngine,
  FtsError,
  FtsErrorCode,
  FtsFormat,
  FtsHit,
  FtsStats,
  IndexDescriptor,
  IndexEntry,
  IndexStore,
  IndexStoreCapabilities,
  NormalizedFtsConfig,
  SearchRequest,
  SearchResponse,
  Tokenizer,
  TokenizerId
]

export const codes: readonly FtsErrorCode[] = FTS_ERROR_CODES
export const configHash = computeConfigHash(normalizeFtsConfig({fields: ['title'], tokenizerId: 'unicode-v1'}))
export const envelope = IndexEnvelopeSchema
`,
      'utf8'
    )
    run(
      'npm',
      [
        'install',
        '--no-save',
        '--ignore-scripts',
        '--offline',
        '--no-audit',
        '--no-fund',
        join(packDirectory, filename ?? '')
      ],
      project
    )
    run(process.execPath, [tsc, '--noEmit', '-p', project], project)
    const installed = JSON.parse(
      await readFile(join(project, 'node_modules/@sunsy30-repo/bmfts/package.json'), 'utf8')
    ) as {
      name?: string
    }
    expect(installed.name).toBe('@sunsy30-repo/bmfts')
    const installedProtobuf = JSON.parse(
      await readFile(join(project, 'node_modules/@bufbuild/protobuf/package.json'), 'utf8')
    ) as {version?: string}
    const declaredProtobuf = JSON.parse(await readFile(join(packageRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>
    }
    expect(installedProtobuf.version).toBe(declaredProtobuf.dependencies?.['@bufbuild/protobuf'])
  }, 120_000)
})
