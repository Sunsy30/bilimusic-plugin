import {bmknowError} from '../contracts/errors.ts'
import {PLUGIN_ID} from '../plugin.ts'
import type {SourceConfig} from '../sources/model.ts'
import {loadSources, type SourceStorage} from '../sources/store.ts'
import {expectArgs, expectOnly, ToolInputError, type ToolDescriptor} from './descriptor.ts'

/** Summary returned by the read-only source tools. A type alias keeps it
 * assignable to the SDK's `Json` result type. */
export type SourceSummary = {
  id: string
  title: string
  kind: SourceConfig['kind']
  enabled: boolean
  chunk: {maxChars: number; overlap: number}
}

const SOURCE_SUMMARY_SCHEMA = {
  type: 'object',
  required: ['id', 'title', 'kind', 'enabled', 'chunk'],
  properties: {
    id: {type: 'string'},
    title: {type: 'string'},
    kind: {type: 'string', enum: ['manual', 'http']},
    enabled: {type: 'boolean'},
    chunk: {
      type: 'object',
      required: ['maxChars', 'overlap'],
      properties: {maxChars: {type: 'integer'}, overlap: {type: 'integer'}}
    }
  }
}

/** `list-sources` descriptor. Source reads need only KV storage. */
export const LIST_SOURCES_TOOL: ToolDescriptor = {
  name: `${PLUGIN_ID}.list-sources`,
  title: '列出知识来源',
  description: 'Return the configured knowledge sources sorted by id.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {}},
  outputSchema: {
    type: 'object',
    required: ['sources'],
    properties: {sources: {type: 'array', items: SOURCE_SUMMARY_SCHEMA}}
  },
  risk: 'read',
  confirm: 'never',
  requiredPermissions: []
}

/** `describe-source` descriptor. */
export const DESCRIBE_SOURCE_TOOL: ToolDescriptor = {
  name: `${PLUGIN_ID}.describe-source`,
  title: '查看知识来源',
  description: 'Return one configured knowledge source by id.',
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['id'],
    properties: {id: {type: 'string'}}
  },
  outputSchema: SOURCE_SUMMARY_SCHEMA,
  risk: 'read',
  confirm: 'never',
  requiredPermissions: []
}

/** Descriptors for tools implemented as pure functions below. */
export const SOURCE_TOOLS: readonly ToolDescriptor[] = [LIST_SOURCES_TOOL, DESCRIBE_SOURCE_TOOL]

function compareSources(left: SourceSummary, right: SourceSummary): number {
  if (left.id < right.id) return -1
  if (left.id > right.id) return 1
  return 0
}

function summarize(source: SourceConfig): SourceSummary {
  return {id: source.id, title: source.title, kind: source.kind, enabled: source.enabled, chunk: {...source.chunk}}
}

/**
 * `list-sources` handler: stable id order, no mutation of the input.
 *
 * @param sources - Validated plugin sources.
 * @returns Summaries sorted by id.
 */
export function listSources(sources: readonly SourceConfig[]): {sources: SourceSummary[]} {
  return {sources: sources.map(summarize).sort(compareSources)}
}

/**
 * `describe-source` handler.
 *
 * @param sources - Validated plugin sources.
 * @param args - Tool arguments; `{id}` is required.
 * @returns The matching source summary.
 */
export function describeSource(sources: readonly SourceConfig[], args: unknown): SourceSummary {
  const record = expectArgs(args)
  expectOnly(record, ['id'])
  if (typeof record.id !== 'string' || record.id.length === 0) {
    throw new ToolInputError('id', 'must be a non-empty string')
  }
  const source = sources.find(candidate => candidate.id === record.id)
  if (source === undefined) throw new ToolInputError('id', `unknown source: ${record.id}`)
  return summarize(source)
}

async function loadIntact(storage: SourceStorage): Promise<SourceConfig[]> {
  const loaded = await loadSources(storage)
  if (loaded.problems.length > 0) {
    if (!loaded.recoverable) {
      throw bmknowError('invalid_config', 'source config: stored schema is not supported', {
        reason: 'unsupported_schema'
      })
    }
    throw bmknowError('invalid_config', 'source config: stored configuration is unreadable', {
      reason: 'unreadable_config'
    })
  }
  return loaded.sources
}

/**
 * `list-sources` handler backed by the persisted configuration.
 *
 * @param storage - KV namespace holding the source list.
 * @returns Summaries sorted by id.
 */
export async function listSourcesTool(storage: SourceStorage): Promise<{sources: SourceSummary[]}> {
  return listSources(await loadIntact(storage))
}

/**
 * `describe-source` handler backed by the persisted configuration.
 *
 * @param storage - KV namespace holding the source list.
 * @param args - Tool arguments; `{id}` is required.
 * @returns The matching source summary.
 */
export async function describeSourceTool(storage: SourceStorage, args: unknown): Promise<SourceSummary> {
  return describeSource(await loadIntact(storage), args)
}
