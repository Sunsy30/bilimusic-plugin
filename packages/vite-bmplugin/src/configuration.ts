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

/** Value type produced by one field literal from a configuration definition. */
type FieldValue<Field extends SettingField> = Field extends {type: 'boolean'}
  ? boolean
  : Field extends {type: 'integer'}
    ? number
    : Field extends {type: 'string'}
      ? string
      : Field extends {type: 'enum'; values: readonly (infer Value extends string)[]}
        ? Value
        : never

/**
 * Values provided by a configuration, keyed by field key and typed by the
 * matching field. Keep the field declaration literal — declare the fields
 * inline in {@link defineConfiguration} or add `as const` to a separately
 * declared array — so the keys stay narrow and each value keeps its type
 * instead of widening to `string | number | boolean`.
 *
 * @see defineConfiguration
 */
export type SettingsOf<Fields extends readonly SettingField[]> = {
  /** Current value of the field with this key. */
  readonly [Field in Fields[number] as Field['key']]: FieldValue<Field>
}

/**
 * Settings snapshot whose values are typed by the configuration's fields.
 * Defaults are applied for fields the host has not stored yet.
 */
export type SettingsSnapshotOf<Fields extends readonly SettingField[]> = {
  /** Configuration schema version reported by the host. */
  readonly version: number
  /** Revision of this snapshot; it changes whenever the host updates settings. */
  readonly revision: Revision
  /** Current value of every declared field, with defaults applied. */
  readonly values: SettingsOf<Fields>
  /**
   * Reads one field from this snapshot.
   * @param key - Key of the field to read.
   * @returns The field's current value.
   */
  read<Key extends keyof SettingsOf<Fields>>(key: Key): SettingsOf<Fields>[Key]
}

/**
 * Connected view over a configuration, returned by
 * {@link ConfigurationHandle.connect}. Reads are typed by the declared fields.
 */
export interface SettingsView<Fields extends readonly SettingField[]> {
  /** Reads the full snapshot, applying defaults for fields the host omitted. */
  read(): Promise<SettingsSnapshotOf<Fields>>
  /**
   * Reads one field, applying its default when the host has not stored it.
   * @param key - Key of the field to read.
   * @returns The field's current value.
   */
  read<Key extends keyof SettingsOf<Fields>>(key: Key): Promise<SettingsOf<Fields>[Key]>
  /**
   * Subscribes to snapshot updates. The listener also receives the merged
   * defaults, and is called once per host change.
   * @param listener - Called with each new snapshot.
   * @returns A cleanup that removes the listener and unsubscribes once the
   * last listener is gone.
   */
  onChanged(listener: (snapshot: SettingsSnapshotOf<Fields>) => void): Cleanup
}

/** Host settings API that {@link ConfigurationHandle.connect} binds to. */
export interface SettingsSdk {
  /** Settings API exposed by the host SDK. */
  readonly settings: {
    /** Reads the raw snapshot from the host. */
    read(): Promise<SettingsSnapshot>
    /** Subscribes to raw snapshot updates from the host. */
    onChanged(handler: (snapshot: SettingsSnapshot) => void | Promise<void>): Cleanup
  }
}

/**
 * Frozen configuration handle produced by {@link defineConfiguration}. Field
 * metadata is validated immediately; typed reads and change notifications
 * become available after {@link ConfigurationHandle.connect}.
 */
export interface ConfigurationHandle<Fields extends readonly SettingField[]> {
  /** Configuration schema version declared by the plugin. */
  readonly settingsVersion: number
  /** Frozen field definitions, preserving their literal types. */
  readonly fields: Fields
  /**
   * Binds the handle to the host SDK.
   * @param sdk - Host settings API.
   * @returns A view whose reads are typed by the declared fields.
   */
  connect(sdk: SettingsSdk): SettingsView<Fields>
  /**
   * Reads the full snapshot. Requires {@link ConfigurationHandle.connect}.
   * @returns The current snapshot with defaults applied.
   * @throws BmpluginError when the handle is not connected.
   */
  read(): Promise<SettingsSnapshotOf<Fields>>
  /**
   * Reads one field. Requires {@link ConfigurationHandle.connect}.
   * @param key - Key of the field to read.
   * @returns The field's current value, with its default applied.
   * @throws BmpluginError when the handle is not connected.
   */
  read<Key extends keyof SettingsOf<Fields>>(key: Key): Promise<SettingsOf<Fields>[Key]>
  /**
   * Subscribes to snapshot updates. Requires
   * {@link ConfigurationHandle.connect}.
   * @param listener - Called with each new snapshot.
   * @returns A cleanup that removes the listener and unsubscribes once the
   * last listener is gone.
   * @throws BmpluginError when the handle is not connected.
   */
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

/**
 * Validates an unknown value as a plugin configuration: version, field types,
 * key format, defaults and duplicate keys.
 *
 * @param value - Candidate configuration, typically parsed from JSON.
 * @param label - Path prefix used in validation error messages.
 * @returns The validated configuration with the declared fields.
 * @throws BmpluginError when the shape or any field is invalid.
 */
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

/**
 * Defines the plugin configuration for the `src/configuration.ts` default
 * export. Fields are validated and frozen once, and typed reads infer each
 * value from the declared field literal. The adapter merges these fields by
 * key with `manifest.contributes.configuration.fields`; an explicit field with
 * the same key wins.
 *
 * Declare fields inline, or with `as const satisfies readonly SettingField[]`
 * when keeping them in a variable; otherwise their keys and discriminants
 * widen and `read('mode')` falls back to `string | number | boolean`.
 *
 * @example
 * ```ts
 * import {defineConfiguration} from '@bilimusic/vite-bmplugin/configuration'
 *
 * const config = defineConfiguration({
 *   settingsVersion: 1,
 *   fields: [
 *     {key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true},
 *     {key: 'mode', label: 'Mode', scope: 'device', type: 'enum', values: ['compact', 'comfortable'], default: 'compact'}
 *   ]
 * })
 *
 * const view = config.connect(sdk)
 * const enabled = await view.read('enabled') // boolean
 * const mode = await view.read('mode') // 'compact' | 'comfortable'
 * ```
 *
 * @param definition - Schema version and field declarations.
 * @returns A frozen handle with typed reads and change notifications.
 * @throws BmpluginError when the definition is invalid.
 * @see SettingsOf
 */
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

/**
 * Re-validates a handle into the SDK-shaped {@link PluginConfiguration} and
 * drops the typed helpers, for manifest or serialization code that expects
 * plain field definitions.
 *
 * @param handle - Configuration handle created by {@link defineConfiguration}.
 * @returns The plain configuration with validated field metadata.
 * @throws BmpluginError when the handle's configuration is no longer valid.
 */
export function asPluginConfiguration(handle: ConfigurationHandle<readonly SettingField[]>): PluginConfiguration {
  return validateConfiguration({settingsVersion: handle.settingsVersion, fields: handle.fields})
}
