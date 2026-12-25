import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {fromBinary} from '@bufbuild/protobuf'
import {IndexEnvelopeSchema} from '@sunsy30-repo/bmfts/envelope'
import {createIndex} from '@sunsy30-repo/bmfts-minisearch'
import {describe, expect, it} from 'vitest'
import {ENGINE_CONFIG} from '../src/contracts/descriptor.ts'
import {
  assertBmknowHeaderMatchesEngine,
  decodeBmknowEnvelope,
  readBmknowEnvelopeHeader,
  type EnvelopeHeader
} from '../src/contracts/envelope.ts'
import {createBmknowEngine} from '../src/index/engine.ts'
import {importSources, type ImportSourceInput} from '../src/index/import.ts'
import {createGenerationStore, generationKeys, pointerNamesGeneration} from '../src/index/generation.ts'
import {sha256Hex} from '../src/index/sha256.ts'
import {createTextStore} from '../src/index/text-store.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {MAX_SOURCE_TEXT_CHARS, MAX_TOTAL_TEXT_CHARS} from '../src/contracts/types.ts'
import type {SourceConfig} from '../src/sources/model.ts'

function source(overrides: Partial<SourceConfig> = {}): SourceConfig {
  return {
    id: 'notes',
    title: 'Notes',
    kind: 'manual',
    location: 'notes',
    chunk: {maxChars: 40, overlap: 0},
    enabled: true,
    ...overrides
  }
}

function input(documents: ImportSourceInput['documents'], overrides: Partial<SourceConfig> = {}): ImportSourceInput {
  return {source: source(overrides), documents}
}

function bytes(text: string): Uint8Array {
  return utf8Encode(text)
}

function setup(): {
  blob: ReturnType<typeof createMockBlobApi>
  storage: ReturnType<typeof createMockStorage>
} {
  return {blob: createMockBlobApi(), storage: createMockStorage()}
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

const DOCUMENT = '# 知识库\n\n检索系统支持中文与 English。\n'

describe('importSources', () => {
  it('commits a manifest and engine envelope behind the pointer', async () => {
    const {blob, storage} = setup()
    const result = await importSources({
      generation: 'g1',
      sources: [input([{path: 'notes.md', bytes: bytes(DOCUMENT)}])],
      blob,
      storage,
      now: () => 1234
    })
    expect(result).toMatchObject({documents: 1, chunks: 1, manifestBytes: expect.any(Number)})
    expect(result.pointer.generation).toBe('g1')

    const loaded = await createGenerationStore({blob, storage}).loadCurrent()
    expect(loaded?.pointer).toEqual(result.pointer)
    const payload = decodeBmknowEnvelope(loaded?.manifest ?? new Uint8Array(0))
    expect(payload.createdAt).toBe(1234)
    expect(payload.sources).toEqual([
      {
        id: 'notes',
        title: 'Notes',
        version: '1234',
        hash: sha256Hex(bytes(DOCUMENT)),
        importedAt: 1234,
        enabled: true
      }
    ])
    expect(payload.documents).toMatchObject([
      {id: 'notes/notes.md', sourceId: 'notes', title: '知识库', path: 'notes.md', lineCount: 4}
    ])
    expect(payload.docStore).toEqual({store: 'blob', prefix: 'bmknow/index/g1/doc'})
    expect(payload.engineIndex).toMatchObject({
      key: generationKeys('g1').engineKey,
      bytes: loaded?.engine.byteLength,
      hash: sha256Hex(loaded?.engine ?? new Uint8Array(0))
    })
  })

  it('stores original text so chunks reassemble to the document bytes', async () => {
    const {blob, storage} = setup()
    const text = '# 标题\n\n第一段内容。\n\nSecond paragraph with English words.\n'
    await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes(text)}], {chunk: {maxChars: 4, overlap: 2}})],
      blob,
      storage
    })
    const payload = decodeBmknowEnvelope(
      (await createGenerationStore({blob, storage}).loadCurrent())?.manifest ?? new Uint8Array(0)
    )
    expect(payload.chunks.length).toBeGreaterThan(10)
    const textStore = createTextStore({blob, generation: 'g1'})
    const parts: Uint8Array[] = []
    // The manifest sorts chunks by id; id order is not byte order across digit
    // boundaries, so reassemble by byte offset.
    for (const chunk of [...payload.chunks].sort((left, right) => left.byteStart - right.byteStart)) {
      const ref = {
        key: `${textStore.prefix}/${chunk.hash}.bin`,
        bytes: chunk.byteEnd - chunk.byteStart,
        hash: chunk.hash
      }
      parts.push(await textStore.read(ref))
    }
    const joined = parts.reduce((sum, part) => sum + part.byteLength, 0)
    const stored = new Uint8Array(joined)
    let offset = 0
    for (const part of parts) {
      stored.set(part, offset)
      offset += part.byteLength
    }
    expect(stored).toEqual(bytes(text))
  })

  it('indexes chunk text so the engine answers Chinese queries', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [input([{path: 'notes.md', bytes: bytes(DOCUMENT)}])],
      blob,
      storage
    })
    const loaded = await createGenerationStore({blob, storage}).loadCurrent()
    const payload = decodeBmknowEnvelope(loaded?.manifest ?? new Uint8Array(0))
    const engine = createIndex(ENGINE_CONFIG)
    await engine.open(payload.descriptor, loaded?.engine ?? new Uint8Array(0))
    const response = await engine.search({query: '检索'})
    expect(response.hits[0]?.docId).toBe(payload.chunks[0]?.id)
    await engine.close()
  })

  it('hashes a multi-document source from its sorted document hashes', async () => {
    const {blob, storage} = setup()
    const first = bytes('# One\n\nalpha')
    const second = bytes('# Two\n\nbeta')
    await importSources({
      generation: 'g1',
      sources: [
        input([
          {path: 'b.md', bytes: second},
          {path: 'a.md', bytes: first}
        ])
      ],
      blob,
      storage
    })
    const payload = decodeBmknowEnvelope(
      (await createGenerationStore({blob, storage}).loadCurrent())?.manifest ?? new Uint8Array(0)
    )
    const expected = sha256Hex(utf8Encode([sha256Hex(first), sha256Hex(second)].sort().join('\n')))
    expect(payload.sources[0]?.hash).toBe(expected)
    expect(payload.documents.map(document => document.id)).toEqual(['notes/a.md', 'notes/b.md'])
  })

  it('keeps disabled sources and the HTTPS location', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [
        input([{path: 'a.md', bytes: bytes('body')}], {
          id: 'web',
          title: 'Web',
          kind: 'http',
          location: 'https://example.com/notes.md',
          enabled: false
        })
      ],
      blob,
      storage
    })
    const payload = decodeBmknowEnvelope(
      (await createGenerationStore({blob, storage}).loadCurrent())?.manifest ?? new Uint8Array(0)
    )
    expect(payload.sources[0]).toMatchObject({
      id: 'web',
      url: 'https://example.com/notes.md',
      enabled: false
    })
  })

  it('freezes a deterministic read-only Frozen snapshot', async () => {
    const first = setup()
    const second = setup()
    const documents = [
      {path: 'a.md', bytes: bytes('# Alpha\n\nalpha beta\n')},
      {path: 'b.md', bytes: bytes('# Beta\n\ngamma alpha\n')}
    ]
    await importSources({
      generation: 'g1',
      sources: [input(documents)],
      blob: first.blob,
      storage: first.storage,
      now: () => 1000
    })
    await importSources({
      generation: 'g1',
      sources: [input([...documents].reverse())],
      blob: second.blob,
      storage: second.storage,
      now: () => 2000
    })
    const loaded = await createGenerationStore({blob: first.blob, storage: first.storage}).loadCurrent()
    const reversed = await createGenerationStore({blob: second.blob, storage: second.storage}).loadCurrent()
    const payload = decodeBmknowEnvelope(loaded?.manifest ?? new Uint8Array(0))
    expect(payload.descriptor.engine.id).toBe('bmfts.frozen')
    expect(readBmknowEnvelopeHeader(loaded?.manifest ?? new Uint8Array(0)).engine.id).toBe('bmfts.frozen')
    expect(reversed?.engine).toEqual(loaded?.engine)

    const engine = createBmknowEngine()
    await engine.open(payload.descriptor, loaded?.engine ?? new Uint8Array(0))
    expect(await codeOf(() => engine.add([{id: 'x'}]))).toBe('invalid_config')
    expect(await codeOf(() => engine.remove([payload.chunks[0]?.id ?? '']))).toBe('invalid_config')
    await engine.close()
  })

  it('reports manifest header stats that match the engine envelope', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes(DOCUMENT)}])],
      blob,
      storage
    })
    const loaded = await createGenerationStore({blob, storage}).loadCurrent()
    const payload = decodeBmknowEnvelope(loaded?.manifest ?? new Uint8Array(0))
    const header = readBmknowEnvelopeHeader(loaded?.manifest ?? new Uint8Array(0))
    expect(header.stats).toMatchObject({
      documents: payload.chunks.length,
      bytes: loaded?.engine.byteLength,
      terms: expect.any(Number)
    })
    expect(header.stats.terms).toBeGreaterThan(0)
    const engineMessage = fromBinary(IndexEnvelopeSchema, loaded?.engine ?? new Uint8Array(0))
    const engineHeader: EnvelopeHeader = {
      format: engineMessage.format,
      schemaVersion: engineMessage.schemaVersion,
      engine: {
        id: engineMessage.engine?.id ?? '',
        version: engineMessage.engine?.version ?? ''
      },
      configHash: engineMessage.configHash,
      tokenizerId: engineMessage.tokenizerId,
      stats: {
        documents: Number(engineMessage.stats?.documents ?? BigInt(0)),
        terms: Number(engineMessage.stats?.terms ?? BigInt(0)),
        bytes: Number(engineMessage.stats?.bytes ?? BigInt(0))
      }
    }
    expect(() => assertBmknowHeaderMatchesEngine(header, engineHeader)).not.toThrow()
  })

  it('records the document language in the manifest', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes('正文'), lang: 'zh-CN'}])],
      blob,
      storage
    })
    const payload = decodeBmknowEnvelope(
      (await createGenerationStore({blob, storage}).loadCurrent())?.manifest ?? new Uint8Array(0)
    )
    expect(payload.documents[0]?.lang).toBe('zh-CN')
  })

  async function searchChunkIds(text: string, overlap: number): Promise<{ids: string[]; chunks: number}> {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes(text)}], {chunk: {maxChars: 11, overlap}})],
      blob,
      storage
    })
    const loaded = await createGenerationStore({blob, storage}).loadCurrent()
    const payload = decodeBmknowEnvelope(loaded?.manifest ?? new Uint8Array(0))
    const engine = createIndex(ENGINE_CONFIG)
    await engine.open(payload.descriptor, loaded?.engine ?? new Uint8Array(0))
    const response = await engine.search({query: 'alpha'})
    await engine.close()
    return {ids: response.hits.map(hit => hit.docId), chunks: payload.chunks.length}
  }

  it('applies source overlap to engine text without changing chunk ranges', async () => {
    const text = 'aaaaaalpha beta beta'
    const withOverlap = await searchChunkIds(text, 6)
    // Only the second chunk starts with a standalone `alpha`: chunk 0 is
    // `aaaaaalpha `, and chunk 1 only gains `alpha` from the overlap tail.
    expect(withOverlap.chunks).toBeGreaterThan(1)
    expect(withOverlap.ids).toContain('notes/a.md#11')
    const withoutOverlap = await searchChunkIds(text, 0)
    expect(withoutOverlap.ids).not.toContain('notes/a.md#11')
  })

  it('rejects more than twenty enabled sources before writing anything', async () => {
    const {blob, storage} = setup()
    const sources = Array.from({length: 21}, (_, index) =>
      input([{path: 'a.md', bytes: bytes('x')}], {id: `s${String(index)}`})
    )
    expect(await codeOf(() => importSources({generation: 'g1', sources, blob, storage}))).toBe('index_too_large')
    expect((await blob.list({prefix: 'bmknow/'})).items).toEqual([])
  })

  it('writes no text objects when a later source is invalid', async () => {
    const {blob, storage} = setup()
    expect(
      await codeOf(() =>
        importSources({
          generation: 'g1',
          sources: [
            input([{path: 'a.md', bytes: bytes('ok')}]),
            input([{path: 'b.md', bytes: Uint8Array.from([0xff])}], {id: 'other'})
          ],
          blob,
          storage
        })
      )
    ).toBe('invalid_document')
    expect((await blob.list({prefix: 'bmknow/'})).items).toEqual([])
  })

  it('discards a failed build so the same generation id can be rebuilt', async () => {
    const {blob, storage} = setup()
    const first = await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes('one')}])],
      blob,
      storage
    })
    expect(
      await codeOf(() =>
        importSources({
          generation: 'g2',
          sources: [input([{path: 'a.md', bytes: bytes('two')}])],
          blob,
          storage,
          expectedRevision: 'stale'
        })
      )
    ).toBe('duplicate_id')
    expect((await blob.list({prefix: 'bmknow/index/g2/'})).items).toEqual([])
    expect((await createGenerationStore({blob, storage}).loadCurrent())?.pointer).toEqual(first.pointer)
    const retry = await importSources({
      generation: 'g2',
      sources: [input([{path: 'a.md', bytes: bytes('three')}])],
      blob,
      storage
    })
    expect(retry.pointer.generation).toBe('g2')
  })

  it('refuses a generation directory that already has objects', async () => {
    const {blob, storage} = setup()
    await blob.put({key: 'bmknow/index/g1/build.lock', bytes: new Uint8Array(1)})
    expect(
      await codeOf(() =>
        importSources({generation: 'g1', sources: [input([{path: 'a.md', bytes: bytes('one')}])], blob, storage})
      )
    ).toBe('duplicate_id')
    expect((await blob.list({prefix: 'bmknow/index/g1/'})).items).toHaveLength(1)
  })

  it('validates an HTTPS source without relying on the URL global', async () => {
    const original = globalThis.URL
    const {blob, storage} = setup()
    try {
      // The plugin backend has no WHATWG URL; imports must not depend on it.
      // @ts-expect-error test-only removal of a Web global
      globalThis.URL = undefined
      await importSources({
        generation: 'g1',
        sources: [
          input([{path: 'notes.md', bytes: bytes('body')}], {
            id: 'web',
            title: 'Web',
            kind: 'http',
            location: 'https://exa%mple.com/notes.md'
          })
        ],
        blob,
        storage
      })
    } finally {
      globalThis.URL = original
    }
    const payload = decodeBmknowEnvelope(
      (await createGenerationStore({blob, storage}).loadCurrent())?.manifest ?? new Uint8Array(0)
    )
    expect(payload.sources[0]).toMatchObject({id: 'web', url: 'https://exa%mple.com/notes.md'})
  })

  it('rejects duplicate sources and documents', async () => {
    const {blob, storage} = setup()
    expect(
      await codeOf(() =>
        importSources({
          generation: 'g1',
          sources: [input([{path: 'a.md', bytes: bytes('one')}]), input([{path: 'b.md', bytes: bytes('two')}])],
          blob,
          storage
        })
      )
    ).toBe('duplicate_id')
    expect(
      await codeOf(() =>
        importSources({
          generation: 'g1',
          sources: [
            input([
              {path: 'a.md', bytes: bytes('one')},
              {path: 'a.md', bytes: bytes('two')}
            ])
          ],
          blob,
          storage
        })
      )
    ).toBe('duplicate_id')
  })

  it('rejects empty source lists and empty sources', async () => {
    const {blob, storage} = setup()
    expect(await codeOf(() => importSources({generation: 'g1', sources: [], blob, storage}))).toBe('invalid_document')
    expect(await codeOf(() => importSources({generation: 'g1', sources: [input([])], blob, storage}))).toBe(
      'invalid_document'
    )
  })

  it('fences the commit against an older pointer revision', async () => {
    const {blob, storage} = setup()
    const first = await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes('one')}])],
      blob,
      storage
    })
    expect(
      await codeOf(() =>
        importSources({
          generation: 'g2',
          sources: [input([{path: 'a.md', bytes: bytes('two')}])],
          blob,
          storage,
          expectedRevision: 'stale'
        })
      )
    ).toBe('duplicate_id')
    expect((await createGenerationStore({blob, storage}).loadCurrent())?.pointer).toEqual(first.pointer)
  })

  it('rejects an invalid generation id before writing anything', async () => {
    const {blob, storage} = setup()
    expect(
      await codeOf(() =>
        importSources({generation: '../g1', sources: [input([{path: 'a.md', bytes: bytes('x')}])], blob, storage})
      )
    ).toBe('invalid_config')
    expect((await blob.list({prefix: 'bmknow/'})).items).toEqual([])
  })

  it('rejects a generation id that was already committed', async () => {
    const {blob, storage} = setup()
    const sources = [input([{path: 'a.md', bytes: bytes('one')}])]
    await importSources({generation: 'g1', sources, blob, storage})
    expect(await codeOf(() => importSources({generation: 'g1', sources, blob, storage}))).toBe('duplicate_id')
  })

  it('keeps the generation when a commit fails after applying the pointer', async () => {
    const {blob, storage} = setup()
    const flaky = {
      get: storage.get,
      commit: async (input: Parameters<typeof storage.commit>[0]) => {
        await storage.commit(input)
        throw new Error('response lost')
      }
    }
    await expect(
      importSources({
        generation: 'g1',
        sources: [input([{path: 'a.md', bytes: bytes(DOCUMENT)}])],
        blob,
        storage: flaky
      })
    ).rejects.toThrow('response lost')
    expect((await createGenerationStore({blob, storage}).loadCurrent())?.pointer.generation).toBe('g1')
    const keys = generationKeys('g1')
    expect(await blob.stat({key: keys.engineKey})).not.toBeNull()
    expect((await blob.list({prefix: 'bmknow/index/g1/doc/'})).items.length).toBeGreaterThan(0)
  })

  it('writes nothing when the manifest URL fails validation', async () => {
    const {blob, storage} = setup()
    const invalid = input([{path: 'a.md', bytes: bytes('body')}], {
      id: 'web',
      kind: 'http',
      location: 'not a url'
    })
    expect(await codeOf(() => importSources({generation: 'g1', sources: [invalid], blob, storage}))).toBe('parse_error')
    expect((await blob.list({prefix: 'bmknow/'})).items).toEqual([])
    expect(await createGenerationStore({blob, storage}).loadCurrent()).toBeNull()
  })

  it('reclaims an interrupted claim so the id becomes reusable', async () => {
    const {blob, storage} = setup()
    await blob.put({key: 'bmknow/index/g0/build.lock', bytes: new Uint8Array(1), expected: null})
    await createGenerationStore({blob, storage, now: () => Date.now() + 60_000}).cleanup({graceMs: 0})
    expect((await blob.list({prefix: 'bmknow/index/g0/'})).items).toEqual([])
    const result = await importSources({
      generation: 'g0',
      sources: [input([{path: 'a.md', bytes: bytes('body')}])],
      blob,
      storage
    })
    expect(result.pointer.generation).toBe('g0')
  })

  it('keeps chunk lookup fields in the engine store', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes('中文字符与 English\n')}], {chunk: {maxChars: 6, overlap: 0}})],
      blob,
      storage
    })
    const loaded = await createGenerationStore({blob, storage}).loadCurrent()
    const payload = decodeBmknowEnvelope(loaded?.manifest ?? new Uint8Array(0))
    const engine = createIndex(ENGINE_CONFIG)
    await engine.open(payload.descriptor, loaded?.engine ?? new Uint8Array(0))
    const target = payload.chunks[0]?.id ?? ''
    const response = await engine.search({query: '中文字符', filter: {chunkId: target}})
    await engine.close()
    expect(response.hits.map(hit => hit.docId)).toEqual([target])
  })

  it('treats pointer history as committed and unreadable pointers as unknown', async () => {
    const {blob, storage} = setup()
    const sources = (path: string): ImportSourceInput[] => [input([{path, bytes: bytes(path)}])]
    await importSources({generation: 'g1', sources: sources('a.md'), blob, storage})
    await importSources({generation: 'g2', sources: sources('b.md'), blob, storage})
    const current = await createGenerationStore({blob, storage}).loadCurrent()
    expect(current?.pointer.previous).toContain('g1')
    expect(await pointerNamesGeneration(storage, 'g1')).toBe(true)
    expect(await pointerNamesGeneration(storage, 'g2')).toBe(true)
    expect(await pointerNamesGeneration(storage, 'g3')).toBe(false)
    const offline = {
      get: () => Promise.reject(new Error('kv offline')),
      commit: storage.commit
    }
    expect(await pointerNamesGeneration(offline, 'g3')).toBe(true)
  })

  it('discards its objects when writing text fails', async () => {
    const {blob, storage} = setup()
    const failing = {
      ...blob,
      put: (item: Parameters<typeof blob.put>[0]) => {
        if (item.key.includes('/doc/')) return Promise.reject(new Error('blob offline'))
        return blob.put(item)
      }
    }
    await expect(
      importSources({
        generation: 'g1',
        sources: [input([{path: 'a.md', bytes: bytes(DOCUMENT)}])],
        blob: failing,
        storage
      })
    ).rejects.toThrow('blob offline')
    expect((await blob.list({prefix: 'bmknow/index/g1/'})).items).toEqual([])
    expect(await createGenerationStore({blob, storage}).loadCurrent()).toBeNull()
  })

  it('rejects invalid UTF-8 before writing text objects', async () => {
    const {blob, storage} = setup()
    expect(
      await codeOf(() =>
        importSources({
          generation: 'g1',
          sources: [input([{path: 'a.md', bytes: Uint8Array.from([0xc3, 0x28])}])],
          blob,
          storage
        })
      )
    ).toBe('invalid_document')
    expect((await blob.list({prefix: 'bmknow/'})).items).toEqual([])
  })

  it('rejects a source over the single-source text limit before writing anything', async () => {
    const {blob, storage} = setup()
    const big = {chunk: {maxChars: 8000, overlap: 0}}
    expect(
      await codeOf(() =>
        importSources({
          generation: 'g1',
          sources: [input([{path: 'a.md', bytes: bytes('x'.repeat(MAX_SOURCE_TEXT_CHARS + 1))}], big)],
          blob,
          storage
        })
      )
    ).toBe('source_too_large')
    expect((await blob.list({prefix: 'bmknow/'})).items).toEqual([])
  })

  it('counts Unicode code points and accepts a source whose UTF-16 length exceeds the limit', async () => {
    const {blob, storage} = setup()
    const text = '\u{1f600}'.repeat(50_001)
    const result = await importSources({
      generation: 'g1',
      sources: [input([{path: 'a.md', bytes: bytes(text)}], {chunk: {maxChars: 8000, overlap: 0}})],
      blob,
      storage
    })
    expect(result.documents).toBe(1)
  })

  it('accepts exactly the single-source and cross-source text limits', async () => {
    const single = setup()
    const exactlyOne = await importSources({
      generation: 'g1',
      sources: [
        input([{path: 'a.md', bytes: bytes('x'.repeat(MAX_SOURCE_TEXT_CHARS))}], {
          chunk: {maxChars: 8000, overlap: 0}
        })
      ],
      blob: single.blob,
      storage: single.storage
    })
    expect(exactlyOne.documents).toBe(1)

    const total = setup()
    const perSource = MAX_TOTAL_TEXT_CHARS / 3
    const sources = Array.from({length: 3}, (_, index) =>
      input([{path: 'a.md', bytes: bytes('y'.repeat(perSource))}], {
        id: `s${String(index)}`,
        chunk: {maxChars: 8000, overlap: 0}
      })
    )
    expect(MAX_SOURCE_TEXT_CHARS).toBeGreaterThanOrEqual(perSource)
    const exactlyAll = await importSources({
      generation: 'g1',
      sources,
      blob: total.blob,
      storage: total.storage
    })
    expect(exactlyAll.documents).toBe(3)
  })

  it('rejects total text over the cross-source limit before writing anything', async () => {
    const {blob, storage} = setup()
    const big = {chunk: {maxChars: 8000, overlap: 0}}
    const chunk = 'x'.repeat(75_001)
    const sources = Array.from({length: 4}, (_, index) =>
      input([{path: 'a.md', bytes: bytes(chunk)}], {id: `s${String(index)}`, ...big})
    )
    expect(MAX_TOTAL_TEXT_CHARS).toBeLessThan(4 * 75_001)
    expect(await codeOf(() => importSources({generation: 'g1', sources, blob, storage}))).toBe('source_too_large')
    expect((await blob.list({prefix: 'bmknow/'})).items).toEqual([])
  })
})
