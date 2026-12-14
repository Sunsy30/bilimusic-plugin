import {createMockBlobApi, createMockStorage, validateToolDescriptor} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {importSources} from '../src/index/import.ts'
import {utf8Encode} from '../src/index/utf8.ts'
import {assertToolCatalog, KNOWLEDGE_TOOLS} from '../src/tools/catalog.ts'
import {ToolInputError} from '../src/tools/descriptor.ts'
import {readTool, READ_TOOL} from '../src/tools/read.ts'
import {searchTool, SEARCH_TOOL} from '../src/tools/search.ts'
import type {SourceConfig} from '../src/sources/model.ts'

const PLUGIN_ID = 'sunsy30.bmknow'
const NOTES = '# Alpha\n\nAlpha beta gamma.\n\n# Beta\n\nDelta epsilon alpha.\n'
/** Long enough to span several chunks at `maxChars: 80`. */
const LONG_NOTES = Array.from({length: 6}, () => NOTES).join('\n')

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

async function seed(
  blob: ReturnType<typeof createMockBlobApi>,
  storage: ReturnType<typeof createMockStorage>
): Promise<void> {
  await importSources({
    generation: 'g1',
    sources: [{source: source(), documents: [{path: 'notes.md', bytes: utf8Encode(LONG_NOTES)}]}],
    blob,
    storage
  })
}

async function fieldOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    expect(error).toBeInstanceOf(ToolInputError)
    return (error as ToolInputError).field
  }
  throw new Error('expected the tool to fail')
}

describe('KNOWLEDGE_TOOLS', () => {
  it('accepts D-31 descriptors and unique namespaced names', () => {
    expect(() => assertToolCatalog()).not.toThrow()
    expect(KNOWLEDGE_TOOLS.map(tool => tool.name)).toEqual([
      'sunsy30.bmknow.list-sources',
      'sunsy30.bmknow.describe-source',
      'sunsy30.bmknow.search',
      'sunsy30.bmknow.read'
    ])
    for (const tool of KNOWLEDGE_TOOLS) {
      expect(() =>
        validateToolDescriptor({...tool, requiredPermissions: [...tool.requiredPermissions]}, PLUGIN_ID)
      ).not.toThrow()
      expect(tool.risk).toBe('read')
      expect(tool.confirm).toBe('never')
    }
  })

  it('rejects duplicate and foreign tool names', () => {
    expect(() => assertToolCatalog([SEARCH_TOOL, SEARCH_TOOL])).toThrow(/duplicate tool name/u)
    expect(() => assertToolCatalog([{...SEARCH_TOOL, name: 'other.search'}])).toThrow(/must start with/u)
  })

  it('keeps search and read argument-free of host permissions for now', () => {
    expect(SEARCH_TOOL.requiredPermissions).toEqual([])
    expect(READ_TOOL.requiredPermissions).toEqual([])
  })
})

describe('searchTool', () => {
  it('returns hits with generation and paging metadata', async () => {
    const {blob, storage} = setup()
    await seed(blob, storage)
    const result = await searchTool({blob, storage}, {query: 'alpha', limit: 1})
    expect(result.generation).toBe('g1')
    expect(result.hits).toHaveLength(1)
    expect(result.hits[0]?.docId).toBe('notes/notes.md')
    expect(result.truncated).toBe(true)
  })

  it('returns an empty page before the first import', async () => {
    const {blob, storage} = setup()
    expect(await searchTool({blob, storage}, {query: 'alpha'})).toEqual({
      generation: null,
      hits: [],
      total: 0,
      truncated: false
    })
  })

  it('rejects malformed arguments with the field name', async () => {
    const {blob, storage} = setup()
    expect(await fieldOf(() => searchTool({blob, storage}, null))).toBe('args')
    expect(await fieldOf(() => searchTool({blob, storage}, {}))).toBe('query')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: ''}))).toBe('query')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', limit: 0}))).toBe('limit')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', limit: 1.5}))).toBe('limit')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', offset: -1}))).toBe('offset')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', operator: 'XOR'}))).toBe('operator')
  })
})

describe('readTool', () => {
  it('reads the requested line range', async () => {
    const {blob, storage} = setup()
    await seed(blob, storage)
    const result = await readTool({blob, storage}, {docId: 'notes/notes.md', lineStart: 1, lineEnd: 1})
    expect(result.generation).toBe('g1')
    expect(result).toMatchObject({sourceId: 'notes', title: 'Alpha', lineStart: 1, lineEnd: 1, text: '# Alpha'})
  })

  it('rejects malformed arguments with the field name', async () => {
    const {blob, storage} = setup()
    expect(await fieldOf(() => readTool({blob, storage}, []))).toBe('args')
    expect(await fieldOf(() => readTool({blob, storage}, {}))).toBe('docId')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: ''}))).toBe('docId')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', lineStart: 0}))).toBe('lineStart')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', lineEnd: 0}))).toBe('lineEnd')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', maxChars: 8001}))).toBe('maxChars')
  })
})
