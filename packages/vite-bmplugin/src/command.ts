import type {CommandContext, Json, Placement, Sdk} from '@bilimusic/plugin-sdk'
import type {CommandContribution} from './contract.js'
import {PLACEMENTS} from './contract.js'
import {assertKnownKeys, expectArray, expectEnum, expectRecord, expectString, fail} from './validation.js'

export type CommandHandler = (sdk: Sdk, args: Json, context: CommandContext) => Json | void | Promise<Json | void>

export interface CommandInput {
  title?: string
  description?: string
  icon?: string
  shortcut?: string
  placements?: readonly Placement[]
  handler: CommandHandler
}

export type CommandManifest = Omit<CommandContribution, 'id' | 'title'> & {title?: string}

export interface CommandDefinition {
  kind: 'command'
  manifest: CommandManifest
  handler: CommandHandler
}

export function validateCommandContribution(value: unknown, label = 'command manifest'): CommandManifest {
  const command = expectRecord(value, label)
  assertKnownKeys(command, ['title', 'description', 'icon', 'shortcut', 'placements'], label)
  const manifest: CommandManifest = {}
  if (command.title !== undefined) manifest.title = expectString(command.title, `${label}.title`, 160)
  if (command.description !== undefined)
    manifest.description = expectString(command.description, `${label}.description`, 512)
  if (command.icon !== undefined) manifest.icon = expectString(command.icon, `${label}.icon`, 512)
  if (command.shortcut !== undefined) manifest.shortcut = expectString(command.shortcut, `${label}.shortcut`, 64)
  if (command.placements !== undefined) {
    manifest.placements = expectArray(command.placements, `${label}.placements`).map((placement, index) =>
      expectEnum(placement, PLACEMENTS, `${label}.placements[${index}]`)
    )
  }
  return Object.freeze(manifest)
}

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
