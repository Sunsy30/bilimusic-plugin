import {createMockBlobApi, createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {utf8Encode} from '../src/index/utf8.ts'
import {
  deleteSourceDocuments,
  documentsKey,
  loadSourceDocumentInfo,
  loadSourceDocuments,
  saveSourceDocuments
} from '../src/sources/documents.ts'

function setup() {
  return {storage: createMockStorage(), blob: createMockBlobApi()}
}

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
  }
  throw new Error('expected the operation to fail')
}

async function reasonOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    const details = (error as {details?: {reason?: string}}).details
    return details?.reason ?? ''
  }
  throw new Error('expected the operation to fail')
}

describe('source document store', () => {
  it('stores raw documents, keeps their metadata and round-trips the bytes', async () => {
    const {storage, blob} = setup()
    const saved = await saveSourceDocuments(
      {storage, blob},
      'notes',
      [
        {path: 'a.md', bytes: utf8Encode('# A\n\nfirst')},
        {path: 'b.md', title: 'Bee', lang: 'en', bytes: utf8Encode('# B\n\nsecond')}
      ],
      {batch: () => 'b1'}
    )
    expect(saved).toEqual({documents: 2, bytes: 21})
    expect(storage.snapshot().get(documentsKey('notes'))?.value).toMatchObject({
      schema: 1,
      sourceId: 'notes',
      batch: 'b1',
      documents: [
        {path: 'a.md', bytes: 10},
        {path: 'b.md', title: 'Bee', lang: 'en', bytes: 11}
      ]
    })
    const info = await loadSourceDocumentInfo({storage}, 'notes')
    expect(info.map(item => item.path)).toEqual(['a.md', 'b.md'])
    const loaded = await loadSourceDocuments({storage, blob}, 'notes')
    expect(loaded.map(document => [document.path, new TextDecoder().decode(document.bytes)])).toEqual([
      ['a.md', '# A\n\nfirst'],
      ['b.md', '# B\n\nsecond']
    ])
    expect(loaded[1]).toMatchObject({title: 'Bee', lang: 'en'})
  })

  it('returns an empty list when a source has no stored documents', async () => {
    const {storage, blob} = setup()
    await expect(loadSourceDocuments({storage, blob}, 'notes')).resolves.toEqual([])
    await expect(loadSourceDocumentInfo({storage}, 'notes')).resolves.toEqual([])
    await expect(deleteSourceDocuments({storage, blob}, 'notes')).resolves.toBeUndefined()
  })

  it('replaces a batch and removes the previous objects after the commit', async () => {
    const {storage, blob} = setup()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('one')}], {
      batch: () => 'b1'
    })
    const firstKeys = (await blob.list({prefix: 'bmknow/sources/notes/'})).items.map(item => item.key)
    expect(firstKeys).toHaveLength(1)
    await saveSourceDocuments(
      {storage, blob},
      'notes',
      [
        {path: 'a.md', bytes: utf8Encode('two')},
        {path: 'b.md', bytes: utf8Encode('three')}
      ],
      {batch: () => 'b2'}
    )
    const remaining = (await blob.list({prefix: 'bmknow/sources/notes/'})).items.map(item => item.key)
    expect(remaining.every(key => key.includes('/b2/'))).toBe(true)
    expect(remaining).toHaveLength(2)
    expect(firstKeys.every(key => !remaining.includes(key))).toBe(true)
    const loaded = await loadSourceDocuments({storage, blob}, 'notes')
    expect(loaded.map(document => new TextDecoder().decode(document.bytes))).toEqual(['two', 'three'])
  })

  it('keeps the stored batch when a concurrent save wins the compare-and-swap', async () => {
    const {storage, blob} = setup()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('one')}], {
      batch: () => 'b1'
    })
    const racing = {
      get: (keys: Parameters<typeof storage.get>[0]) => storage.get(keys),
      commit: async (input: Parameters<typeof storage.commit>[0]) => {
        await storage.commit({
          set: {
            [documentsKey('notes')]: {
              schema: 1,
              sourceId: 'notes',
              batch: 'other',
              documents: [{path: 'x.md', hash: 'a'.repeat(64), bytes: 1}]
            }
          }
        })
        return storage.commit(input)
      }
    }
    expect(
      await codeOf(() =>
        saveSourceDocuments({storage: racing, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('two')}], {
          batch: () => 'b2'
        })
      )
    ).toBe('config_mismatch')
    const keys = (await blob.list({prefix: 'bmknow/sources/notes/'})).items.map(item => item.key)
    expect(keys.some(key => key.includes('/b2/'))).toBe(false)
    expect(keys.some(key => key.includes('/b1/'))).toBe(true)
  })

  it('deletes the envelope and its objects', async () => {
    const {storage, blob} = setup()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('one')}], {
      batch: () => 'b1'
    })
    await deleteSourceDocuments({storage, blob}, 'notes')
    expect(storage.snapshot().has(documentsKey('notes'))).toBe(false)
    expect((await blob.list({prefix: 'bmknow/sources/notes/'})).items).toEqual([])
  })

  it('rejects missing and corrupted document objects on load', async () => {
    const {storage, blob} = setup()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('one')}], {
      batch: () => 'b1'
    })
    const key = (await blob.list({prefix: 'bmknow/sources/notes/'})).items[0]?.key ?? ''
    await blob.delete({key})
    expect(await codeOf(() => loadSourceDocuments({storage, blob}, 'notes'))).toBe('parse_error')
  })

  it('detects a hash mismatch in a stored document', async () => {
    const {storage, blob} = setup()
    await saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('one')}], {
      batch: () => 'b1'
    })
    const key = (await blob.list({prefix: 'bmknow/sources/notes/'})).items[0]?.key ?? ''
    await blob.delete({key})
    await blob.put({key, bytes: utf8Encode('two'), expected: null})
    expect(await codeOf(() => loadSourceDocuments({storage, blob}, 'notes'))).toBe('parse_error')
  })

  it('validates documents before writing anything', async () => {
    const {storage, blob} = setup()
    expect(
      await codeOf(() =>
        saveSourceDocuments({storage, blob}, 'notes', [
          {path: 'a.md', bytes: utf8Encode('one')},
          {path: ' a.md ', bytes: utf8Encode('two')}
        ])
      )
    ).toBe('invalid_document')
    expect(
      await codeOf(() => saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: new Uint8Array()}]))
    ).toBe('invalid_document')
    expect(
      await codeOf(() => saveSourceDocuments({storage, blob}, 'notes', [{path: '../a.md', bytes: utf8Encode('x')}]))
    ).toBe('invalid_document')
    expect(
      await codeOf(() => saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: new Uint8Array([0xff])}]))
    ).toBe('invalid_document')
    expect(await codeOf(() => saveSourceDocuments({storage, blob}, 'notes', []))).toBe('invalid_document')
    expect((await blob.list({prefix: 'bmknow/sources/'})).items).toEqual([])
    expect(storage.size).toBe(0)
  })

  it('rejects a source over the text budget without writing', async () => {
    const {storage, blob} = setup()
    const big = utf8Encode('a'.repeat(100_001))
    expect(await codeOf(() => saveSourceDocuments({storage, blob}, 'notes', [{path: 'big.md', bytes: big}]))).toBe(
      'source_too_large'
    )
    expect(storage.size).toBe(0)
  })

  it('refuses to overwrite a future-schema envelope', async () => {
    const {storage, blob} = setup()
    await storage.commit({set: {[documentsKey('notes')]: {schema: 2, documents: []} as never}})
    expect(
      await reasonOf(() =>
        saveSourceDocuments({storage, blob}, 'notes', [{path: 'a.md', bytes: utf8Encode('one')}], {batch: () => 'b1'})
      )
    ).toBe('unsupported_schema')
    expect(storage.snapshot().get(documentsKey('notes'))?.value).toEqual({schema: 2, documents: []})
  })
})
