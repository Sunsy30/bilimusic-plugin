import {PLUGIN_ID} from '../plugin.ts'
import type {SourceConfig} from '../sources/model.ts'

/** Tool risk levels from D-31. */
export type ToolRisk = 'read' | 'write' | 'destructive' | 'external'

/** Confirmation policy from D-31. */
export type ToolConfirm = 'never' | 'always' | 'risk'

/** D-31 tool descriptor shape; registration waits for the MCP SDK surface. */
export interface ToolDescriptor {
  name: string
  title?: string
  description: string
  inputSchema: Record<string, unknown>
  outputSchema?: Record<string, unknown>
  risk: ToolRisk
  confirm: ToolConfirm
  requiredPermissions: readonly string[]
}

/** Summary returned by the read-only source tools. */
export interface SourceSummary {
  id: string
  title: string
  kind: SourceConfig['kind']
  enabled: boolean
  chunk: SourceConfig['chunk']
}

/** Invalid tool arguments, reported without depending on the SDK. */
export class ToolInputError extends Error {
  readonly field: string

  constructor(field: string, message: string) {
    super(`${field}: ${message}`)
    this.name = 'ToolInputError'
    this.field = field
  }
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
} as const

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

function expectArgs(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolInputError('args', 'must be an object')
  }
  return value as Record<string, unknown>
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
  if (typeof record.id !== 'string' || record.id.length === 0) {
    throw new ToolInputError('id', 'must be a non-empty string')
  }
  const source = sources.find(candidate => candidate.id === record.id)
  if (source === undefined) throw new ToolInputError('id', `unknown source: ${record.id}`)
  return summarize(source)
}
