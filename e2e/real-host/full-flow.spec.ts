import {describe, expect} from 'vitest'
import {TESTBED_CONTRACT} from '../../packages/plugin-testbed-client/src/index.js'
import {
  BUSINESS_PROBE_EXPRESSION,
  PLUGIN_UPDATE_CONTRACT_BASIS,
  RELOAD_CONTRACT_BASIS,
  businessProbe,
  evalLocator,
  pluginState
} from '../fixtures/driver.js'
import {expectedBusinessProbe} from '../fixtures/plugin-project.js'
import {realHostConfigured, realHostTestOptions, requireEvalCapability, test} from '../fixtures/real-host.js'

const configured = realHostConfigured()

describe('real testbed host full-flow e2e (gap when no real-host target is configured)', () => {
  test.skipIf(!configured)(
    'full-flow/lifecycle: install v1 -> update v2 -> reload -> uninstall',
    realHostTestOptions(),
    async ({realHost: host}) => {
      const id = host.project.id
      host.artifacts.event('contract.basis', {
        pluginUpdate: PLUGIN_UPDATE_CONTRACT_BASIS,
        reload: RELOAD_CONTRACT_BASIS
      })

      expect(host.hello.contract).toBe(TESTBED_CONTRACT)
      expect(host.hello.environment.offline).toBe(true)
      const initial = await host.driver.state()
      expect(initial.installed).toEqual([])
      expect(initial.active).toEqual([])

      const preview = await host.driver.previewInstall()
      expect(preview.plan.packages.map(item => item.id)).toContain(id)
      expect((await host.driver.state()).installed).toEqual([])

      const installed = await host.driver.install()
      expect(installed.changed).toBe(true)
      expect(installed.resolved[id]).toBe('1.0.0')
      await pluginState(host.driver, id).toBeInstalled({version: '1.0.0', enabled: true, active: true})

      const updated = await host.driver.updateTarget(host.project, '2.0.0')
      expect(updated.changed).toBe(true)
      expect(updated.resolved[id]).toBe('2.0.0')
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})
      const afterUpdate = await host.driver.state()
      expect(afterUpdate.installed.filter(item => item.id === id)).toHaveLength(1)

      // The local R1 host resolves the install target when id is omitted; the
      // Android phase 1 minimal APK may still lack the dedicated reload method.
      const reloaded = host.targetKind === 'local' ? await host.driver.reload() : await host.driver.reload(id)
      host.artifacts.event('reload.result', {
        mode: reloaded.mode,
        id: reloaded.id,
        response: reloaded.response,
        afterDeactivate: reloaded.afterDeactivate
      })
      if (host.targetKind === 'local') expect(reloaded.mode).toBe('reload')
      if (reloaded.mode === 'reload') {
        expect(reloaded.id).toBe(id)
        expect(reloaded.response).toEqual({ok: true, id, active: true})
      } else {
        expect(reloaded.deactivate).toEqual({ok: true, id, active: false})
        expect(reloaded.activate).toEqual({ok: true, id, active: true})
        expect(reloaded.afterDeactivate).toEqual({version: '2.0.0', enabled: false, active: false})
      }
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})

      const repeated = await host.driver.install()
      expect(repeated.changed).toBe(false)
      expect((await host.driver.state()).installed.filter(item => item.id === id)).toHaveLength(1)

      const deactivated = await host.driver.deactivate(id)
      expect(deactivated).toEqual({ok: true, id, active: false})
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: false, active: false})
      const activated = await host.driver.activate(id)
      expect(activated).toEqual({ok: true, id, active: true})
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})

      const uninstalled = await host.driver.uninstall(id)
      expect(uninstalled).toEqual({ok: true, id})
      await pluginState(host.driver, id).toBeAbsent()
      const finalState = await host.driver.state()
      expect(finalState.installed).toEqual([])
      expect(finalState.active).toEqual([])
    }
  )

  test.skipIf(!configured)(
    'full-flow/business: business probe before/after update and reload (requires eval)',
    realHostTestOptions(),
    async ({realHost: host, skip}) => {
      requireEvalCapability(host, skip)
      const id = host.project.id
      host.artifacts.event('contract.basis', {
        pluginUpdate: PLUGIN_UPDATE_CONTRACT_BASIS,
        reload: RELOAD_CONTRACT_BASIS
      })

      const installed = await host.driver.install()
      expect(installed.resolved[id]).toBe('1.0.0')
      await pluginState(host.driver, id).toBeInstalled({version: '1.0.0', enabled: true, active: true})
      await businessProbe(host.driver).toEqual({...expectedBusinessProbe('1.0.0'), plugin: id})

      const updated = await host.driver.updateTarget(host.project, '2.0.0')
      expect(updated.resolved[id]).toBe('2.0.0')
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})
      await businessProbe(host.driver).toEqual({...expectedBusinessProbe('2.0.0'), plugin: id})

      const reloaded = await host.driver.reload(id)
      host.artifacts.event('reload.result', {mode: reloaded.mode, id: reloaded.id, response: reloaded.response})
      if (reloaded.mode === 'reload') {
        expect(reloaded.id).toBe(id)
        expect(reloaded.response).toEqual({ok: true, id, active: true})
      }
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})
      await businessProbe(host.driver).toEqual({...expectedBusinessProbe('2.0.0'), plugin: id})

      await host.driver.deactivate(id)
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: false, active: false})
      const stale = await evalLocator(host.driver, BUSINESS_PROBE_EXPRESSION).toRejectWithCode('stale_context')
      expect(stale.code).toBe('stale_context')

      await host.driver.activate(id)
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})
      await businessProbe(host.driver).toEqual({...expectedBusinessProbe('2.0.0'), plugin: id})

      await host.driver.uninstall(id)
      await pluginState(host.driver, id).toBeAbsent()
    }
  )
})
