import type {SettingField, SettingsSnapshot} from '@bilimusic/plugin-sdk'
import {describe, expect, expectTypeOf, it, vi} from 'vitest'
import {
  asPluginConfiguration,
  defineConfiguration,
  validateConfiguration,
  type ConfigurationHandle,
  type SettingsOf,
  type SettingsSdk,
  type SettingsView
} from './configuration.js'

const fields = [
  {key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true},
  {key: 'mode', label: 'Mode', scope: 'account', type: 'enum', values: ['compact', 'comfortable'], default: 'compact'},
  {key: 'count', label: 'Count', scope: 'device', type: 'integer', min: 1, max: 9, default: 3},
  {key: 'name', label: 'Name', scope: 'device', type: 'string', maxLength: 20, default: 'default'}
] as const satisfies readonly SettingField[]

// `as const` keeps every key and discriminant literal. These assertions guard
// the inference path: dropping it widens `SettingsOf` to a union of every
// value type and the checks below stop compiling.
type Settings = SettingsOf<typeof fields>
declare const _typedView: SettingsView<typeof fields>
declare const _typedHandle: ConfigurationHandle<typeof fields>

interface Harness {
  sdk: SettingsSdk
  read: ReturnType<typeof vi.fn>
  unsubscribe: ReturnType<typeof vi.fn>
  emit(snapshot: SettingsSnapshot): void
}

function harness(initial: SettingsSnapshot): Harness {
  const read = vi.fn(() => Promise.resolve(initial))
  const unsubscribe = vi.fn()
  let listener: ((snapshot: SettingsSnapshot) => void) | undefined
  const sdk: SettingsSdk = {
    settings: {
      read,
      onChanged(handler) {
        listener = snapshot => {
          Promise.resolve(handler(snapshot)).catch(() => {})
        }
        return unsubscribe
      }
    }
  }
  return {
    sdk,
    read,
    unsubscribe,
    emit(snapshot) {
      listener?.(snapshot)
    }
  }
}

describe('defineConfiguration', () => {
  it('validates, exposes and freezes the configuration', () => {
    const handle = defineConfiguration({settingsVersion: 1, fields})

    expect(handle.settingsVersion).toBe(1)
    expect(handle.fields).toEqual(fields)
    expect(Object.isFrozen(handle)).toBe(true)
    expect(Object.isFrozen(handle.fields)).toBe(true)
    expect(Object.isFrozen(handle.fields[0])).toBe(true)
    expect(asPluginConfiguration(handle)).toEqual({settingsVersion: 1, fields})
  })

  it('reports not_connected before connect for every access path', () => {
    const handle = defineConfiguration({settingsVersion: 1, fields})

    expect(() => handle.read()).toThrow(/Settings are not connected/)
    expect(() => handle.read('mode')).toThrow(/Settings are not connected/)
    expect(() => handle.onChanged(() => {})).toThrow(/Settings are not connected/)
  })

  it('merges defaults, caches the SDK snapshot and delegates after connect', async () => {
    const h = harness({version: 3, revision: 'rev-1', values: {enabled: false}})
    const handle = defineConfiguration({settingsVersion: 1, fields})
    const view = handle.connect(h.sdk)

    const snapshot = await view.read()
    expect(snapshot.version).toBe(3)
    expect(snapshot.revision).toBe('rev-1')
    expect(snapshot.values).toEqual({enabled: false, mode: 'compact', count: 3, name: 'default'})
    expect(snapshot.read('mode')).toBe('compact')

    await view.read('count')
    expect(h.read).toHaveBeenCalledTimes(1)
    expect((await handle.read()).version).toBe(3)
    expect(await handle.read('count')).toBe(3)
  })

  it('publishes updated snapshots and unsubscribes when the last listener leaves', async () => {
    const h = harness({version: 3, revision: 'rev-1', values: {enabled: false}})
    const handle = defineConfiguration({settingsVersion: 1, fields})
    const view = handle.connect(h.sdk)
    await view.read()

    const first = vi.fn()
    const second = vi.fn()
    const cleanupFirst = view.onChanged(first)
    const cleanupSecond = view.onChanged(second)

    h.emit({version: 4, revision: 'rev-2', values: {enabled: true, count: 5}})
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(1)
    const updated = (first.mock.calls[0] as [SettingsSnapshot])[0]
    expect(updated.version).toBe(4)
    expect(updated.revision).toBe('rev-2')
    expect(updated.values).toEqual({enabled: true, mode: 'compact', count: 5, name: 'default'})
    expect(await view.read('count')).toBe(5)

    cleanupFirst()
    expect(h.unsubscribe).not.toHaveBeenCalled()
    h.emit({version: 5, revision: 'rev-3', values: {enabled: false}})
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)

    cleanupSecond()
    expect(h.unsubscribe).toHaveBeenCalledTimes(1)
    h.emit({version: 6, revision: 'rev-4', values: {enabled: true}})
    expect(second).toHaveBeenCalledTimes(2)
  })
})

describe('typed reads', () => {
  it('maps each field key to its value type', () => {
    expectTypeOf<Settings>().toEqualTypeOf<{
      readonly enabled: boolean
      readonly mode: 'compact' | 'comfortable'
      readonly count: number
      readonly name: string
    }>()
  })

  it('infers view and handle reads from the key', () => {
    expectTypeOf<Awaited<ReturnType<typeof _typedView.read<'enabled'>>>>().toEqualTypeOf<boolean>()
    expectTypeOf<Awaited<ReturnType<typeof _typedView.read<'mode'>>>>().toEqualTypeOf<'compact' | 'comfortable'>()
    expectTypeOf<Awaited<ReturnType<typeof _typedView.read<'count'>>>>().toEqualTypeOf<number>()
    expectTypeOf<Awaited<ReturnType<typeof _typedView.read<'name'>>>>().toEqualTypeOf<string>()
    expectTypeOf<Awaited<ReturnType<typeof _typedHandle.read<'mode'>>>>().toEqualTypeOf<'compact' | 'comfortable'>()
  })

  it('accepts only declared keys', () => {
    expectTypeOf<Parameters<typeof _typedView.read>[0]>().toEqualTypeOf<'enabled' | 'mode' | 'count' | 'name'>()
    expectTypeOf<Parameters<typeof _typedHandle.read>[0]>().toEqualTypeOf<'enabled' | 'mode' | 'count' | 'name'>()
  })
})

describe('validateConfiguration', () => {
  it('accepts every field type', () => {
    expect(validateConfiguration({settingsVersion: 2, fields})).toEqual({settingsVersion: 2, fields})
  })

  it('rejects malformed configuration shapes', () => {
    expect(() => validateConfiguration({fields})).toThrow(/settingsVersion must be a safe integer/)
    expect(() => validateConfiguration({settingsVersion: 0, fields: []})).toThrow(/settingsVersion must be positive/)
    expect(() => validateConfiguration({settingsVersion: 1, fields: [], extra: true})).toThrow(
      /unknown field\(s\): extra/
    )
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [fields[0], {...fields[0], label: 'Again'}]
      })
    ).toThrow(/duplicate value: enabled/)
  })

  it('rejects malformed fields', () => {
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [{key: 'Bad Key', label: 'Bad', scope: 'device', type: 'boolean', default: true}]
      })
    ).toThrow(/key must start with a lowercase letter/)
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [{key: 'mode', label: 'Mode', scope: 'device', type: 'enum', values: ['a'], default: 'b'}]
      })
    ).toThrow(/default must be one of its values/)
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [{key: 'count', label: 'Count', scope: 'device', type: 'integer', min: 5, max: 1, default: 3}]
      })
    ).toThrow(/min must not exceed/)
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [{key: 'count', label: 'Count', scope: 'device', type: 'integer', min: 1, max: 5, default: 9}]
      })
    ).toThrow(/default must be within its range/)
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [{key: 'name', label: 'Name', scope: 'device', type: 'string', maxLength: 3, default: 'long'}]
      })
    ).toThrow(/default must fit within maxLength/)
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [{key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: 'yes'}]
      })
    ).toThrow(/default must be a boolean/)
    expect(() =>
      validateConfiguration({
        settingsVersion: 1,
        fields: [{key: 'enabled', label: 'Enabled', scope: 'device', type: 'boolean', default: true, extra: 1}]
      })
    ).toThrow(/unknown field\(s\): extra/)
  })
})
