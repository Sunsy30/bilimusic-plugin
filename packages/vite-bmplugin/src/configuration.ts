import type {
  Cleanup,
  PluginConfiguration,
  Revision,
  SettingField,
  SettingValue,
  SettingsSnapshot
} from '@bilimusic/plugin-sdk'
import {BmpluginError, fail} from './errors.js'
import {assertKnownKeys, assertUnique, expectArray, expectEnum, expectRecord, expectString} from './validation.js'

type FieldValue<Field extends SettingField> = Field extends {type: 'boolean'}
  ? boolean
  : Field extends {type: 'integer'}
    ? number
    : Field extends {type: 'string'}
      ? string
      : Field extends {type: 'enum'; values: readonly (infer Value extends string)[]}
        ? Value
        : never

export type SettingsOf<Fields extends readonly SettingField[]> = {
  readonly [Field in Fields[number] as Field['key']]: FieldValue<Field>
}

export type SettingsSnapshotOf<Fields extends readonly SettingField[]> = {
  readonly version: number
  readonly revision: Revision
  readonly values: SettingsOf<Fields>
  read<Key extends keyof SettingsOf<Fields>>(key: Key): SettingsOf<Fields>[Key]
}

export interface SettingsView<Fields extends readonly SettingField[]> {
  read(): Promise<SettingsSnapshotOf<Fields>>
  read<Key extends keyof SettingsOf<Fields>>(key: Key): Promise<SettingsOf<Fields>[Key]>
  onChanged(listener: (snapshot: SettingsSnapshotOf<Fields>) => void): Cleanup
}

export interface SettingsSdk {
  readonly settings: {
    read(): Promise<SettingsSnapshot>
    onChanged(handler: (snapshot: SettingsSnapshot) => void | Promise<void>): Cleanup
  }
}

export interface ConfigurationHandle<Fields extends readonly SettingField[]> {
  readonly settingsVersion: number
  readonly fields: Fields
  connect(sdk: SettingsSdk): SettingsView<Fields>
  read(): Promise<SettingsSnapshotOf<Fields>>
  read<Key extends keyof SettingsOf<Fields>>(key: Key): Promise<SettingsOf<Fields>[Key]>
  onChanged(listener: (snapshot: SettingsSnapshotOf<Fields>) => void): Cleanup
}

const settingTypes = ['boolean', 'enum', 'integer', 'string'] as const
const fieldKeys: Record<(typeof settingTypes)[number], readonly string[]> = {
  boolean: ['key', 'label', 'scope', 'type', 'default'],
  enum: ['key', 'label', 'scope', 'type', 'values', 'default'],
  integer: ['key', 'label', 'scope', 'type', 'min', 'max', 'default'],
  string: ['key', 'label', 'scope', 'type', 'maxLength', 'default']
}

function expectInteger(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) fail(`${label} must be a safe integer`)
  return value
}

function validateBooleanField(field: Record<string, unknown>, label: string): SettingField {
  if (typeof field.default !== 'boolean') fail(`${label}.default must be a boolean`)
  return field as unknown as SettingField
}

function validateEnumField(field: Record<string, unknown>, label: string): SettingField {
  const values = expectArray(field.values, `${label}.values`).map((item, index) =>
    expectString(item, `${label}.values[${index}]`, 256)
  )
  if (values.length === 0) fail(`${label}.values must not be empty`)
  assertUnique(values, `${label}.values`)
  const fallback = expectString(field.default, `${label}.default`, 256)
  if (!values.includes(fallback)) fail(`${label}.default must be one of its values`)
  return field as unknown as SettingField
}

function validateIntegerField(field: Record<string, unknown>, label: string): SettingField {
  const min = expectInteger(field.min, `${label}.min`)
  const max = expectInteger(field.max, `${label}.max`)
  if (min > max) fail(`${label}.min must not exceed ${label}.max`)
  const fallback = expectInteger(field.default, `${label}.default`)
  if (fallback < min || fallback > max) fail(`${label}.default must be within its range`)
  return field as unknown as SettingField
}

function validateStringField(field: Record<string, unknown>, label: string): SettingField {
  const maxLength = expectInteger(field.maxLength, `${label}.maxLength`)
  if (maxLength < 1) fail(`${label}.maxLength must be positive`)
  const fallback = expectString(field.default, `${label}.default`)
  if (fallback.length > maxLength) fail(`${label}.default must fit within maxLength`)
  return field as unknown as SettingField
}

function validateField(value: unknown, label: string): SettingField {
  const field = expectRecord(value, label)
  const type = expectEnum(field.type, settingTypes, `${label}.type`)
  assertKnownKeys(field, fieldKeys[type], label)
  const key = expectString(field.key, `${label}.key`, 64)
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(key)) {
    fail(`${label}.key must start with a lowercase letter and contain only lowercase letters, digits, _ or -`)
  }
  expectString(field.label, `${label}.label`, 160)
  expectEnum(field.scope, ['device', 'account'] as const, `${label}.scope`)
  if (type === 'boolean') return validateBooleanField(field, label)
  if (type === 'enum') return validateEnumField(field, label)
  if (type === 'integer') return validateIntegerField(field, label)
  return validateStringField(field, label)
}

export function validateConfiguration(value: unknown, label = 'configuration'): PluginConfiguration {
  const configuration = expectRecord(value, label)
  assertKnownKeys(configuration, ['settingsVersion', 'fields'], label)
  const settingsVersion = expectInteger(configuration.settingsVersion, `${label}.settingsVersion`)
  if (settingsVersion < 1) fail(`${label}.settingsVersion must be positive`)
  const fields = expectArray(configuration.fields, `${label}.fields`)
  if (fields.length > 200) fail(`${label}.fields must contain at most 200 entries`)
  const validated = fields.map((field, index) => validateField(field, `${label}.fields[${index}]`))
  assertUnique(
    validated.map(field => field.key),
    `${label}.fields`
  )
  return {settingsVersion, fields: validated}
}

function mergeDefaults(
  fields: readonly SettingField[],
  values: Readonly<Record<string, SettingValue>>
): Record<string, SettingValue> {
  const merged: Record<string, SettingValue> = {...values}
  for (const field of fields) if (merged[field.key] === undefined) merged[field.key] = field.default
  return merged
}

function createView<Fields extends readonly SettingField[]>(fields: Fields, sdk: SettingsSdk): SettingsView<Fields> {
  let snapshot: SettingsSnapshot | undefined
  let typed: SettingsSnapshotOf<Fields> | undefined
  let cleanup: Cleanup | undefined
  const listeners = new Set<(snapshot: SettingsSnapshotOf<Fields>) => void>()

  const wrap = (source: SettingsSnapshot): SettingsSnapshotOf<Fields> => {
    const values = mergeDefaults(fields, source.values) as SettingsOf<Fields>
    return {
      version: source.version,
      revision: source.revision,
      values,
      read: key => values[key]
    }
  }

  const current = async (): Promise<SettingsSnapshotOf<Fields>> => {
    snapshot ??= await sdk.settings.read()
    typed ??= wrap(snapshot)
    return typed
  }

  const notify = (source: SettingsSnapshot): void => {
    snapshot = source
    typed = wrap(source)
    for (const listener of listeners) listener(typed)
  }

  const subscribe = (): void => {
    cleanup ??= sdk.settings.onChanged(next => {
      notify(next)
    })
  }

  const read = async (
    key?: keyof SettingsOf<Fields>
  ): Promise<SettingsSnapshotOf<Fields> | SettingsOf<Fields>[keyof SettingsOf<Fields>]> => {
    const value = await current()
    return key === undefined ? value : value.read(key)
  }

  return {
    read,
    onChanged(listener: (snapshot: SettingsSnapshotOf<Fields>) => void) {
      listeners.add(listener)
      subscribe()
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          cleanup?.()
          cleanup = undefined
        }
      }
    }
  } as unknown as SettingsView<Fields>
}

function requireConnected<Fields extends readonly SettingField[]>(
  view: SettingsView<Fields> | undefined
): SettingsView<Fields> {
  if (view === undefined) throw new BmpluginError('Settings are not connected; call connect(sdk) inside activate()')
  return view
}

export function defineConfiguration<const Fields extends readonly SettingField[]>(definition: {
  readonly settingsVersion: number
  readonly fields: Fields
}): Readonly<ConfigurationHandle<Fields>> {
  validateConfiguration(definition)
  const fields = Object.freeze(definition.fields.map(field => Object.freeze({...field}))) as unknown as Fields
  let connected: SettingsView<Fields> | undefined
  const connect = (sdk: SettingsSdk): SettingsView<Fields> => {
    connected = createView(fields, sdk)
    return connected
  }
  const handle: Record<string, unknown> = {settingsVersion: definition.settingsVersion, fields}
  Object.defineProperties(handle, {
    connect: {value: connect, enumerable: false},
    read: {
      value: (key?: keyof SettingsOf<Fields>) => requireConnected(connected).read(key as never),
      enumerable: false
    },
    onChanged: {
      value: (listener: (snapshot: SettingsSnapshotOf<Fields>) => void) =>
        requireConnected(connected).onChanged(listener),
      enumerable: false
    }
  })
  Object.freeze(handle)
  return handle as unknown as Readonly<ConfigurationHandle<Fields>>
}

export function asPluginConfiguration(handle: ConfigurationHandle<readonly SettingField[]>): PluginConfiguration {
  return validateConfiguration({settingsVersion: handle.settingsVersion, fields: handle.fields})
}
