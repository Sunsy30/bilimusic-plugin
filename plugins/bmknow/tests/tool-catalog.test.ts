import {MAX_QUERY_LENGTH} from '@sunsy30-repo/bmfts-minisearch'
import {createMockBlobApi, createMockMcp, createMockStorage, validateToolDescriptor} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import {importSources} from '../src/index/import.ts'
import {MAX_READ_CHARS} from '../src/index/read.ts'
import {MAX_SEARCH_LIMIT} from '../src/index/search.ts'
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

async function codeOf(operation: () => unknown): Promise<string> {
  try {
    await operation()
  } catch (error) {
    return (error as {code?: string}).code ?? ''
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
      expect(() => validateToolDescriptor(tool, PLUGIN_ID)).not.toThrow()
      expect(tool.risk).toBe('read')
      expect(tool.confirm).toBe('never')
    }
  })

  it('advertises the bounds enforced by the handlers', () => {
    expect(SEARCH_TOOL.inputSchema).toMatchObject({
      required: ['query'],
      properties: {
        query: {minLength: 1, maxLength: MAX_QUERY_LENGTH},
        limit: {minimum: 1, maximum: MAX_SEARCH_LIMIT},
        offset: {minimum: 0},
        operator: {enum: ['OR', 'AND']}
      }
    })
    expect(READ_TOOL.inputSchema).toMatchObject({
      required: ['docId'],
      properties: {
        lineStart: {minimum: 1},
        lineEnd: {minimum: 1},
        maxChars: {minimum: 1, maximum: MAX_READ_CHARS}
      }
    })
  })

  it('rejects duplicate and foreign tool names', () => {
    expect(() => assertToolCatalog([SEARCH_TOOL, SEARCH_TOOL])).toThrow(/duplicate tool name/u)
    expect(() => assertToolCatalog([{...SEARCH_TOOL, name: 'other.search'}])).toThrow(/must start with/u)
  })

  it('leaves permissions empty until the blob runtime is declared', () => {
    // The manifest does not request storage.blob yet; registration must revisit this.
    expect(SEARCH_TOOL.requiredPermissions).toEqual([])
    expect(READ_TOOL.requiredPermissions).toEqual([])
  })
})

describe('tool registration shape', () => {
  it('registers and dispatches through the mock MCP registry', async () => {
    const mcp = createMockMcp({pluginId: PLUGIN_ID, granted: () => new Set()})
    const {blob, storage} = setup()
    await mcp.registerTool(SEARCH_TOOL, args => searchTool({blob, storage}, args))
    await mcp.registerTool(READ_TOOL, args => readTool({blob, storage}, args))
    await seed(blob, storage)
    expect(mcp.listTools().map(tool => tool.name)).toEqual(['sunsy30.bmknow.read', 'sunsy30.bmknow.search'])
    expect(await mcp.callTool('sunsy30.bmknow.search', {query: 'alpha', limit: 1})).toMatchObject({
      generation: 'g1',
      hits: [{docId: 'notes/notes.md'}]
    })
    expect(await mcp.callTool('sunsy30.bmknow.read', {docId: 'notes/notes.md', lineEnd: 1})).toMatchObject({
      text: '# Alpha'
    })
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

  it('forwards the operator to the engine', async () => {
    const {blob, storage} = setup()
    await importSources({
      generation: 'g1',
      sources: [
        {
          source: source(),
          documents: [
            {path: 'a.md', bytes: utf8Encode('alpha\n')},
            {path: 'b.md', bytes: utf8Encode('epsilon\n')}
          ]
        }
      ],
      blob,
      storage
    })
    const or = await searchTool({blob, storage}, {query: 'alpha epsilon', limit: 50, operator: 'OR'})
    const and = await searchTool({blob, storage}, {query: 'alpha epsilon', limit: 50, operator: 'AND'})
    expect(or.total).toBe(2)
    expect(and.total).toBe(0)
  })

  it('accepts the documented limit boundary and rejects the next value', async () => {
    const {blob, storage} = setup()
    await seed(blob, storage)
    await expect(searchTool({blob, storage}, {query: 'alpha', limit: MAX_SEARCH_LIMIT})).resolves.toBeDefined()
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'alpha', limit: MAX_SEARCH_LIMIT + 1}))).toBe(
      'limit'
    )
  })

  it('rejects malformed arguments with the field name', async () => {
    const {blob, storage} = setup()
    expect(await fieldOf(() => searchTool({blob, storage}, null))).toBe('args')
    expect(await fieldOf(() => searchTool({blob, storage}, {}))).toBe('query')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: ''}))).toBe('query')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: '   '}))).toBe('query')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'x'.repeat(MAX_QUERY_LENGTH + 1)}))).toBe('query')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', limit: 0}))).toBe('limit')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', limit: 1.5}))).toBe('limit')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', offset: -1}))).toBe('offset')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', offset: 1.5}))).toBe('offset')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', operator: 'XOR'}))).toBe('operator')
    expect(await fieldOf(() => searchTool({blob, storage}, {query: 'a', offest: 5}))).toBe('offest')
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

  it('applies lineStart and lineEnd independently', async () => {
    const {blob, storage} = setup()
    await seed(blob, storage)
    expect(await readTool({blob, storage}, {docId: 'notes/notes.md', lineStart: 3})).toMatchObject({
      lineStart: 3,
      text: expect.stringMatching(/^Alpha beta gamma\./u)
    })
    expect(await readTool({blob, storage}, {docId: 'notes/notes.md', lineEnd: 2})).toMatchObject({
      lineStart: 1,
      lineEnd: 2
    })
  })

  it('accepts the documented maxChars boundary and rejects the next value', async () => {
    const {blob, storage} = setup()
    await seed(blob, storage)
    await expect(readTool({blob, storage}, {docId: 'notes/notes.md', maxChars: MAX_READ_CHARS})).resolves.toMatchObject(
      {truncated: false}
    )
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', maxChars: MAX_READ_CHARS + 1}))).toBe('maxChars')
  })

  it('leaves a reversed range to the index layer', async () => {
    const {blob, storage} = setup()
    await seed(blob, storage)
    expect(await codeOf(() => readTool({blob, storage}, {docId: 'notes/notes.md', lineStart: 3, lineEnd: 2}))).toBe(
      'invalid_config'
    )
  })

  it('rejects malformed arguments with the field name', async () => {
    const {blob, storage} = setup()
    expect(await fieldOf(() => readTool({blob, storage}, []))).toBe('args')
    expect(await fieldOf(() => readTool({blob, storage}, {}))).toBe('docId')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: ''}))).toBe('docId')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', lineStart: 0}))).toBe('lineStart')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', lineEnd: 0}))).toBe('lineEnd')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', maxChars: 0}))).toBe('maxChars')
    expect(await fieldOf(() => readTool({blob, storage}, {docId: 'x', lineend: 2}))).toBe('lineend')
  })
})
