import {createMockStorage} from '@bilimusic/plugin-testkit'
import {describe, expect, it} from 'vitest'
import type {SourceConfig} from '../src/sources/model.ts'
import {SOURCES_KEY} from '../src/sources/store.ts'
import {ToolInputError} from '../src/tools/descriptor.ts'
import {describeSource, describeSourceTool, listSources, listSourcesTool, SOURCE_TOOLS} from '../src/tools/sources.ts'

const SOURCES: SourceConfig[] = [
  {id: 'zeta', title: 'Zeta', kind: 'manual', location: 'z.md', chunk: {maxChars: 800, overlap: 80}, enabled: false},
  {
    id: 'alpha',
    title: 'Alpha',
    kind: 'http',
    location: 'https://example.com/a.md',
    chunk: {maxChars: 400, overlap: 40},
    enabled: true
  }
]

function fieldOf(operation: () => unknown): string {
  try {
    operation()
  } catch (error) {
    expect(error).toBeInstanceOf(ToolInputError)
    return (error as ToolInputError).field
  }
  throw new Error('expected the tool to fail')
}

describe('SOURCE_TOOLS', () => {
  it('uses D-31 descriptor fields and the plugin id prefix', () => {
    expect(SOURCE_TOOLS.map(tool => tool.name)).toEqual([
      'sunsy30.bmknow.list-sources',
      'sunsy30.bmknow.describe-source'
    ])
    for (const tool of SOURCE_TOOLS) {
      expect(tool.name.startsWith('sunsy30.bmknow.')).toBe(true)
      expect(tool.description.length).toBeGreaterThan(0)
      expect(tool.inputSchema).toMatchObject({type: 'object'})
      expect(tool.risk).toBe('read')
      expect(tool.confirm).toBe('never')
      expect(tool.requiredPermissions).toEqual([])
    }
  })
})

describe('listSources', () => {
  it('returns summaries sorted by id without mutating the input', () => {
    const before = structuredClone(SOURCES)
    const result = listSources(SOURCES)
    expect(result.sources.map(source => source.id)).toEqual(['alpha', 'zeta'])
    expect(result.sources[1]).toMatchObject({title: 'Zeta', kind: 'manual', enabled: false})
    expect(SOURCES).toEqual(before)
  })
})

describe('describeSource', () => {
  it('returns one source by id', () => {
    expect(describeSource(SOURCES, {id: 'alpha'})).toMatchObject({
      id: 'alpha',
      title: 'Alpha',
      kind: 'http',
      chunk: {maxChars: 400, overlap: 40}
    })
  })

  it('rejects malformed arguments and unknown ids', () => {
    expect(fieldOf(() => describeSource(SOURCES, null))).toBe('args')
    expect(fieldOf(() => describeSource(SOURCES, {id: ''}))).toBe('id')
    expect(fieldOf(() => describeSource(SOURCES, {id: 42}))).toBe('id')
    expect(fieldOf(() => describeSource(SOURCES, {id: 'missing'}))).toBe('id')
    expect(fieldOf(() => describeSource(SOURCES, {id: 'alpha', extra: true}))).toBe('extra')
    let message = ''
    try {
      describeSource(SOURCES, {id: 'missing secret text'})
    } catch (error) {
      message = error instanceof Error ? error.message : ''
    }
    expect(message).toBe('id: unknown source')
    expect(message).not.toContain('secret')
  })
})

describe('persisted source handlers', () => {
  it('lists and describes sources from KV storage', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: SOURCES} as never}})
    await expect(listSourcesTool(storage)).resolves.toEqual({
      sources: [
        {
          id: 'alpha',
          title: 'Alpha',
          kind: 'http',
          enabled: true,
          chunk: {maxChars: 400, overlap: 40}
        },
        {
          id: 'zeta',
          title: 'Zeta',
          kind: 'manual',
          enabled: false,
          chunk: {maxChars: 800, overlap: 80}
        }
      ]
    })
    await expect(describeSourceTool(storage, {id: 'zeta'})).resolves.toMatchObject({title: 'Zeta', enabled: false})
  })

  it('rejects unknown ids and damaged configurations', async () => {
    const storage = createMockStorage()
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: SOURCES} as never}})
    await expect(describeSourceTool(storage, {id: 'missing'})).rejects.toBeInstanceOf(ToolInputError)
    await storage.commit({set: {[SOURCES_KEY]: {schema: 1, sources: [{id: 'broken'}]} as never}})
    await expect(listSourcesTool(storage)).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'unreadable_config'}
    })
    await storage.commit({set: {[SOURCES_KEY]: {schema: 2, sources: SOURCES} as never}})
    await expect(listSourcesTool(storage)).rejects.toMatchObject({
      code: 'invalid_config',
      details: {reason: 'unsupported_schema'}
    })
  })
})
