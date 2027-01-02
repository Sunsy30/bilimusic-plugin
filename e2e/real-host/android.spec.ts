import {describe, expect} from 'vitest'
import {TESTBED_CONTRACT} from '../../packages/plugin-testbed-client/src/index.js'
import {PLUGIN_UPDATE_CONTRACT_BASIS, RELOAD_CONTRACT_BASIS, pluginState} from '../fixtures/driver.js'
import {realAndroidHostConfigured, realHostTestOptions, test} from '../fixtures/real-host.js'

const configured = realAndroidHostConfigured()
const CAPABILITY_KEYS = ['executablePlugins', 'blob', 'mcp', 'eval', 'audit', 'frontendCdp'] as const

// Android phase 1 acceptance (2027-01-02 host-dev-1 ruling + host-dev-2 r3):
// - Phase 1 is the minimal control mode only: the main window is about:blank,
//   it does not load the main frontend, does not mount the real plugin page and
//   adds no Android-specific control method; hello truthfully reports
//   frontend.kind=none/frontendCdp=false (even when bootstrap requests cdp:true)
//   and plugin-ui skips through the capability gate with a gap pending
//   testbed-android-visible-host.
// - This spec runs against the real signed debug APK on the Medium_Phone_36
//   AVD through @bilimusic/plugin-testbed-client (run-as bootstrap, launch
//   component resolution, ready/hello, control plane, state, install/lifecycle,
//   shutdown/exit record and cleanup). The shared fixture teardown asserts the
//   close result observes the owner exit record with code 0.
// - Real plugin page (SurfaceControlViewHost) CDP evaluate/dom/screenshot is a
//   required acceptance in the follow-up testbed-android-visible-host step:
//   embedded production frontend, real BiliMusic frontend opens the plugin page
//   via extension_open_view/extension_layout_view, and the client adb-forwards
//   the renderer devtools socket. plugin-ui stops skipping there.
// - Deterministic testbed-only auto-open of the target plugin page, if added to
//   a visible host, must share the extension_open_view runtime path and be
//   recorded in contract/fixtures/matrix for Windows and Android; otherwise
//   E2E opens the page through real UI/CDP interaction.
// CI has no device/APK and skips explicitly; fake-adb results are not Android
// host evidence, real devices remain untested.
describe(
  'real testbed Android emulator e2e (gap when BILIMUSIC_TESTBED_ANDROID_APK is unset; phase 1 minimal control mode)',
  {timeout: 180_000},
  () => {
    test.skipIf(!configured)(
      'android/phase1: minimal control mode reports platform android, no frontend, offline, and usable state',
      realHostTestOptions(),
      async ({realHost: host}) => {
        expect(host.targetKind).toBe('android')
        expect(host.hello.contract).toBe(TESTBED_CONTRACT)
        expect(host.hello.platform).toBe('android')
        expect(host.hello.hostVersion.length).toBeGreaterThan(0)
        expect(host.hello.environment.offline).toBe(true)
        expect(host.hello.frontend).toEqual({kind: 'none', capabilities: []})
        expect(host.hello.capabilities.frontendCdp).toBe(host.hello.frontend.kind === 'cdp')
        for (const key of CAPABILITY_KEYS) {
          expect(host.hello.capabilities[key]).toBe(false)
        }
        host.artifacts.event('android.phase1', {
          platform: host.hello.platform,
          hostVersion: host.hello.hostVersion,
          frontend: host.hello.frontend,
          capabilities: {...host.hello.capabilities}
        })

        const initial = await host.driver.state()
        expect(initial.installed).toEqual([])
        expect(initial.active).toEqual([])
        expect(initial.catalog).toBeNull()

        const error = await host.driver.expectTestbedError('android.cdp.unavailable', () => host.testbed.cdp.config())
        expect(error.code).toBe('cdp_unavailable')
      }
    )

    test.skipIf(!configured)(
      'full-flow/android: install v1 -> update v2 -> reload -> uninstall',
      realHostTestOptions(),
      async ({realHost: host}) => {
        expect(host.targetKind).toBe('android')
        const id = host.project.id
        host.artifacts.event('contract.basis', {
          pluginUpdate: PLUGIN_UPDATE_CONTRACT_BASIS,
          reload: RELOAD_CONTRACT_BASIS
        })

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

        const reloaded = await host.driver.reload(id)
        host.artifacts.event('reload.result', {
          mode: reloaded.mode,
          id: reloaded.id,
          response: reloaded.response,
          afterDeactivate: reloaded.afterDeactivate
        })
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
  }
)
