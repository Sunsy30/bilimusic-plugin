import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {ENGINE_CONFIG_HASH} from '../src/contracts/descriptor.ts'
import {POINTER_KEY} from '../src/index/generation.ts'
import {importSources} from '../src/index/import.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import type {SourceConfig} from '../src/sources/model.ts'
import {ToolInputError} from '../src/tools/descriptor.ts'
import {statusTool} from '../src/tools/status.ts'

function source(overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id: 'notes',
    title: 'Notes',
    kind: 'manual',
    location: 'notes',
    chunk: {maxChars: 80, overlap: 0},
    enabled: true,
    ...overrides
  }
}

function setup(): {
  blob: ReturnType<typeof createMockBlobApi>
  storage: ReturnType<typeof createMockStorage>
} {
  return {blob: createMockBlobApi(), storage: createMockStorage()}
}

async function fieldOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    expect(error).toBeInstanceOf(ToolInputError)
    return (error as ToolInputError).field
  }
  throw new Error('expected the operation to fail')
}

describe('statusTool', () => {
  it('reports an empty knowledge base before the first commit', async () => {
    const {blob, storage} = setup()
    const quota = await blob.usage()
    expect(await statusTool({blob, storage}, null)).toEqual({
      state: 'empty',
      generation: null,
      createdAt: null,
      indexBytes: 0,
      manifestBytes: 0,
      engineBytes: 0,
      docs: 0,
      sources: 0,
      enabledSources: 0,
      chunks: 0,
      quota,
      tier: 'tier0'
    })
  })

  it('reports the committed generation, counts, size and quota', async () => {
    const {blob, storage} = setup()
    const now = 1_700_000_000_000
    const imported = await importSources({
      generation: 'g1',
      now: () => now,
      sources: [
        {
          source: source(),
          documents: [{path: 'a.md', bytes: utf8Encode('# Alpha\n\nBody text.\n')}]
        },
        {
          source: source({id: 'draft', title: 'Draft', location: 'draft', enabled: false}),
          documents: [{path: 'b.md', bytes: utf8Encode('Draft text.\n')}]
        }
      ],
      blob,
      storage
    })
    const quota = await blob.usage()
    expect(await statusTool({blob, storage}, {})).toEqual({
      state: 'ready',
      generation: 'g1',
      createdAt: now,
      indexBytes: imported.manifestBytes + imported.engineBytes,
      manifestBytes: imported.manifestBytes,
      engineBytes: imported.engineBytes,
      docs: imported.documents,
      sources: 2,
      enabledSources: 1,
      chunks: imported.chunks,
      quota,
      tier: 'tier0',
      configHash: ENGINE_CONFIG_HASH
    })
    expect(quota.usedBytes).toBeGreaterThan(0)
    expect(quota.objectCount).toBeGreaterThan(0)
  })

  it('reports a damaged pointer as an error state with quota', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [{source: source(), documents: [{path: 'a.md', bytes: utf8Encode('Body\n')}]}],
      blob,
      storage
    })
    await storage.commit({set: {[POINTER_KEY]: {schema: 2}}})
    const quota = await blob.usage()
    expect(await statusTool({blob, storage}, undefined)).toEqual({
      state: 'error',
      generation: null,
      createdAt: null,
      indexBytes: 0,
      manifestBytes: 0,
      engineBytes: 0,
      docs: 0,
      sources: 0,
      enabledSources: 0,
      chunks: 0,
      quota,
      tier: 'tier0',
      error: {code: 'parse_error', message: 'generation pointer: unsupported schema'}
    })
  })

  it('reports a damaged manifest as an error state', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [{source: source(), documents: [{path: 'a.md', bytes: utf8Encode('Body\n')}]}],
      blob,
      storage
    })
    await blob.put({key: 'bmknow/index/g1/manifest.bin', bytes: Uint8Array.from([1, 2, 3])})
    const quota = await blob.usage()
    expect(await statusTool({blob, storage}, {})).toMatchObject({
      state: 'error',
      generation: null,
      quota,
      tier: 'tier0',
      error: {code: 'parse_error'}
    })
  })

  it('reports a quota usage failure as an error state', async () => {
    const {blob, storage} = setup()
    const failing = {
      ...blob,
      usage: async () => {
        throw new Error('quota unavailable')
      }
    }
    expect(await statusTool({blob: failing, storage}, {})).toEqual({
      state: 'error',
      generation: null,
      createdAt: null,
      indexBytes: 0,
      manifestBytes: 0,
      engineBytes: 0,
      docs: 0,
      sources: 0,
      enabledSources: 0,
      chunks: 0,
      quota: {limitBytes: 0, usedBytes: 0, objectCount: 0, physicalBytes: 0},
      tier: 'tier0',
      error: {code: 'parse_error', message: 'quota unavailable'}
    })
  })

  it('preserves a coded quota error', async () => {
    const {blob, storage} = setup()
    const failing = {
      ...blob,
      usage: async () => {
        throw Object.assign(new Error('quota denied'), {code: 'permission_denied'})
      }
    }
    expect(await statusTool({blob: failing, storage}, {})).toMatchObject({
      state: 'error',
      error: {code: 'permission_denied', message: 'quota denied'}
    })
  })

  it('accepts no arguments and rejects malformed arguments', async () => {
    const {blob, storage} = setup()
    await expect(statusTool({blob, storage}, undefined)).resolves.toMatchObject({state: 'empty'})
    await expect(statusTool({blob, storage}, null)).resolves.toMatchObject({state: 'empty'})
    await expect(statusTool({blob, storage}, {})).resolves.toMatchObject({state: 'empty'})
    expect(await fieldOf(() => statusTool({blob, storage}, []))).toBe('args')
    expect(await fieldOf(() => statusTool({blob, storage}, 'x'))).toBe('args')
    expect(await fieldOf(() => statusTool({blob, storage}, {limit: 1}))).toBe('limit')
  })
})
