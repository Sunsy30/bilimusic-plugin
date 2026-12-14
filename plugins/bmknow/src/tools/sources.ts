import {PLUGIN_ID} from '../plugin.ts'
import type {SourceConfig} from '../sources/model.ts'
import {expectArgs, expectOnly, ToolInputError, type ToolDescriptor} from './descriptor.ts'

/** Summary returned by the read-only source tools. */
export interface SourceSummary {
  id: string
  title: string
  kind: SourceConfig['kind']
  enabled: boolean
  chunk: SourceConfig['chunk']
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

/** Descriptors for tools implemented as pure functions below. Source reads
 * need `knowledge.read` once the host exposes it and the manifest declares it. */
export const SOURCE_TOOLS: readonly ToolDescriptor[] = [
  {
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
  },
  {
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
]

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
