import type {KnowledgeStatus} from '../contracts/results.ts'
import {statusKnowledge, type StatusOptions} from '../index/status.ts'
import {PLUGIN_ID} from '../plugin.ts'
import {expectArgs, expectOnly, type ToolDescriptor} from './descriptor.ts'

/** Current index generation, counts, size and storage quota. */
export const STATUS_TOOL: ToolDescriptor = {
  name: `${PLUGIN_ID}.status`,
  title: '查看知识库状态',
  description:
    'Return the current knowledge index state, generation, document and source counts, serialized size, tier and storage quota.',
  inputSchema: {type: 'object', additionalProperties: false, properties: {}},
  outputSchema: {
    type: 'object',
    required: [
      'state',
      'generation',
      'createdAt',
      'indexBytes',
      'manifestBytes',
      'engineBytes',
      'docs',
      'sources',
      'enabledSources',
      'chunks',
      'quota',
      'tier'
    ],
    properties: {
      state: {type: 'string', enum: ['empty', 'ready', 'error']},
      generation: {type: ['string', 'null']},
      createdAt: {type: ['integer', 'null']},
      indexBytes: {type: 'integer'},
      manifestBytes: {type: 'integer'},
      engineBytes: {type: 'integer'},
      docs: {type: 'integer'},
      sources: {type: 'integer'},
      enabledSources: {type: 'integer'},
      chunks: {type: 'integer'},
      quota: {
        type: 'object',
        required: ['limitBytes', 'usedBytes', 'objectCount', 'physicalBytes'],
        properties: {
          limitBytes: {type: 'integer'},
          usedBytes: {type: 'integer'},
          objectCount: {type: 'integer'},
          physicalBytes: {type: 'integer'}
        }
      },
      tier: {type: 'string', enum: ['tier0']},
      configHash: {type: 'string'},
      error: {
        type: 'object',
        required: ['code', 'message'],
        properties: {code: {type: 'string'}, message: {type: 'string'}}
      }
    }
  },
  risk: 'read',
  confirm: 'never',
  requiredPermissions: ['storage.blob']
}

function expectEmptyArgs(args: unknown): void {
  if (args === undefined || args === null) return
  const record = expectArgs(args)
  expectOnly(record, [])
}

/**
 * `status` handler: validates empty arguments, then reads the index state.
 *
 * @param deps - Blob store (including quota usage) and key-value storage.
 * @param args - No arguments; `null`, omitted and `{}` are accepted.
 * @returns Current knowledge status snapshot.
 */
export async function statusTool(
  deps: Pick<StatusOptions, 'blob' | 'storage'>,
  args: unknown
): Promise<KnowledgeStatus> {
  expectEmptyArgs(args)
  return statusKnowledge(deps)
}
