import {spawnSync} from 'node:child_process'
import {mkdtemp, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {afterEach, describe, expect, it} from 'vitest'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const repoRoot = fileURLToPath(new URL('../../..', import.meta.url))
// Consumers are most likely on the pinned TypeScript 6, so check with it.
const tsc = join(repoRoot, 'node_modules/typescript/bin/tsc')
const roots: string[] = []

function run(command: string, args: string[], cwd: string): string {
  const result = spawnSync(command, args, {cwd, encoding: 'utf8', shell: process.platform === 'win32'})
  if (result.status !== 0) {
    const detail = (result.stderr || result.stdout || result.error?.message || '').trim()
    throw new Error(`${command} ${args.join(' ')} failed${detail.length > 0 ? ': ' + detail : ''}`)
  }
  return result.stdout
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('published package', () => {
  it('installs from the tarball and type-checks every public export', async () => {
    const packDirectory = await mkdtemp(join(packageRoot, '.tmp-fts-pack-'))
    roots.push(packDirectory)
    const packed = JSON.parse(
      run('npm', ['pack', '--json', '--silent', '--pack-destination', packDirectory], packageRoot)
    ) as {filename?: string; files?: {path: string}[]}[]
    const filename = packed[0]?.filename
    expect(filename).toBeDefined()
    const packedPaths = (packed[0]?.files ?? []).map(file => file.path)
    expect(packedPaths).toContain('contracts/proto/bmfts/v1/envelope.proto')
    expect(packedPaths).toContain('dist/gen/bmfts/v1/envelope_pb.js')
    expect((await readdir(packDirectory)).filter(file => file.endsWith('.tgz'))).toHaveLength(1)

    const project = await mkdtemp(join(packageRoot, '.tmp-fts-consumer-'))
    roots.push(project)
    await writeFile(
      join(project, 'package.json'),
      JSON.stringify({name: 'fts-consumer', version: '1.0.0', private: true, type: 'module'}),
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
      `import {FTS_ERROR_CODES, type FtsDocument, type FtsEngine, type FtsError, type FtsErrorCode} from '@bilimusic/fts'
import type {FtsFormat, FtsHit, FtsStats, IndexDescriptor, IndexEntry, IndexStore, IndexStoreCapabilities} from '@bilimusic/fts'
import type {SearchRequest, SearchResponse, Tokenizer, TokenizerId} from '@bilimusic/fts'
import {IndexEnvelopeSchema} from '@bilimusic/fts/envelope'

export type PublicTypes = [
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
  SearchRequest,
  SearchResponse,
  Tokenizer,
  TokenizerId
]

export const codes: readonly FtsErrorCode[] = FTS_ERROR_CODES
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
    const installed = JSON.parse(await readFile(join(project, 'node_modules/@bilimusic/fts/package.json'), 'utf8')) as {
      name?: string
    }
    expect(installed.name).toBe('@bilimusic/fts')
  }, 120_000)
})
