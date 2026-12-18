import type {CommandContext, IconReference, Json, Placement, Sdk} from '@bilimusic/plugin-sdk'
import {HOST_ICON_SLOTS} from '@bilimusic/plugin-sdk/contract'
import type {CommandContribution} from './contract.js'
import {PLACEMENTS} from './contract.js'
import {
  assertKnownKeys,
  expectArray,
  expectEnum,
  expectLocalId,
  expectRecord,
  expectString,
  fail
} from './validation.js'

/**
 * Command handler. It runs in the backend QuickJS context, receives the SDK,
 * the invocation arguments, and the command context, and may return a JSON
 * value or nothing.
 */
export type CommandHandler = (sdk: Sdk, args: Json, context: CommandContext) => Json | void | Promise<Json | void>

/** Author input for {@link defineCommand}. */
export interface CommandInput {
  /**
   * Display title. The id comes from the file name.
   * @default the command id
   */
  title?: string
  /** Optional description shown in the command palette. */
  description?: string
  /** Icon slot name or package-relative icon path. */
  icon?: NonNullable<CommandContribution['icon']>
  /** Default keyboard shortcut, for example `Ctrl+Shift+P`. */
  shortcut?: string
  /**
   * Places where the host exposes the command.
   * @default []
   */
  placements?: readonly Placement[]
  /** Function bound to the command in the backend QuickJS context. */
  handler: CommandHandler
}

/**
 * Manifest fields of a command, excluding `id` and the resolved title. This is
 * the pure-data part that the adapter merges into the manifest.
 */
export type CommandManifest = Omit<CommandContribution, 'id' | 'title'> & {
  /** Title supplied by the author; the adapter falls back to the command id when absent. */
  title?: string
}

/** A command as returned by {@link defineCommand}. */
export interface CommandDefinition {
  /** Discriminator added by {@link defineCommand}. */
  kind: 'command'
  /** Pure data read during the build; no handler code is serialized. */
  manifest: CommandManifest
  /** Runtime handler registered through `virtual:bmplugin/commands`. */
  handler: CommandHandler
}

/**
 * Validates a command manifest fragment. Unknown keys and invalid field types
 * are rejected; a missing title is allowed because the adapter falls back to
 * the command id.
 *
 * @param value - Untrusted command manifest.
 * @param label - Path shown in error messages. Defaults to `command manifest`.
 * @returns A frozen manifest fragment.
 * @throws BmpluginError when a field is invalid or unknown.
 */
export function validateCommandContribution(value: unknown, label = 'command manifest'): CommandManifest {
  const command = expectRecord(value, label)
  assertKnownKeys(command, ['title', 'description', 'icon', 'shortcut', 'placements'], label)
  const manifest: CommandManifest = {}
  if (command.title !== undefined) manifest.title = expectString(command.title, `${label}.title`, 160)
  if (command.description !== undefined)
    manifest.description = expectString(command.description, `${label}.description`, 512)
  if (command.icon !== undefined) manifest.icon = normalizeIcon(command.icon, `${label}.icon`)
  if (command.shortcut !== undefined) manifest.shortcut = expectString(command.shortcut, `${label}.shortcut`, 64)
  if (command.placements !== undefined) {
    manifest.placements = expectArray(command.placements, `${label}.placements`).map((placement, index) =>
      expectEnum(placement, PLACEMENTS, `${label}.placements[${index}]`)
    )
  }
  return Object.freeze(manifest)
}

/**
 * Defines a command for a `src/commands/<id>.ts` default export. The adapter
 * reads the returned manifest during the build and bundles the handler into
 * `code/main.js`; commands never become separate entry points. The id is taken
 * from the file name and the title falls back to it. An explicit command with
 * the same id in `manifest.contributes.commands` replaces this manifest entry;
 * the handler still comes from this module.
 *
 * @example
 * ```ts
 * export default defineCommand({
 *   title: 'Play / pause',
 *   placements: ['player.toolbar'],
 *   handler: async sdk => {
 *     const {status} = await sdk.player.getState()
 *     await sdk.player.run({kind: status === 'playing' ? 'pause' : 'resume'})
 *   }
 * })
 * ```
 *
 * @throws BmpluginError when the definition contains unknown keys, invalid
 * manifest fields, or a handler that is not a function.
 */
export function defineCommand<const Definition extends CommandInput>(
  definition: Definition
): Readonly<CommandDefinition> {
  const command = expectRecord(definition, 'command')
  assertKnownKeys(command, ['title', 'description', 'icon', 'shortcut', 'placements', 'handler'], 'command')
  const manifest = validateCommandContribution(
    {
      title: command.title,
      description: command.description,
      icon: command.icon,
      shortcut: command.shortcut,
      placements: command.placements
    },
    'command'
  )
  if (typeof command.handler !== 'function') fail('command.handler must be a function')
  return Object.freeze({kind: 'command', manifest, handler: command.handler as CommandHandler})
}

/** Preserve legacy command icon strings and validate structured references. */
export function normalizeIcon(input: unknown, label: string): NonNullable<CommandContribution['icon']> {
  return typeof input === 'string' ? expectString(input, label, 512) : normalizeIconReference(input, label)
}

type HostIconSlot = (typeof HOST_ICON_SLOTS)[number]

function isHostIconSlot(value: unknown): value is HostIconSlot {
  return typeof value === 'string' && (HOST_ICON_SLOTS as readonly string[]).includes(value)
}

/** Views and slots only support structured references, unlike legacy commands. */
export function normalizeIconReference(input: unknown, label: string): IconReference {
  const icon = expectRecord(input, label)
  assertKnownKeys(icon, ['kind', 'id'], label)
  const kind = expectEnum(icon.kind, ['host', 'plugin'] as const, label + '.kind')
  if (kind === 'host') {
    if (!isHostIconSlot(icon.id)) fail(`${label}.id must be a host icon slot`)
    return {kind, id: icon.id}
  }
  return {kind, id: expectLocalId(icon.id, `${label}.id`)}
}
