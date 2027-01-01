import {describe, expect} from 'vitest'
import {pluginState} from '../fixtures/driver.js'
import {realHostConfigured, realHostTestOptions, requireFrontendCdp, test} from '../fixtures/real-host.js'

const configured = realHostConfigured()

interface PageLike {
  locator?: (selector: string) => unknown
}

async function optionalLocatorCount(page: unknown, selector: string): Promise<number | undefined> {
  if (typeof page !== 'object' || page === null) return undefined
  const locator = (page as PageLike).locator
  if (typeof locator !== 'function') return undefined
  const handle: unknown = locator.call(page, selector)
  if (typeof handle !== 'object' || handle === null) return undefined
  const count = (handle as {count?: unknown}).count
  if (typeof count !== 'function') return undefined
  return (count as () => Promise<number>).call(handle)
}

describe('real testbed host plugin UI e2e (requires frontend CDP; gap when no real-host target is configured; Android minimal mode skips pending visible host)', () => {
  test.skipIf(!configured)(
    'full-flow/ui: frontend CDP target and screenshots survive update and reload',
    realHostTestOptions(),
    async ({realHost: host, skip}) => {
      requireFrontendCdp(host, skip)
      const id = host.project.id

      const installed = await host.driver.install()
      expect(installed.resolved[id]).toBe('1.0.0')
      await pluginState(host.driver, id).toBeInstalled({version: '1.0.0', enabled: true, active: true})

      // Select the plugin page by stable target fields (never by target order or count);
      // the Android adb-webview endpoint may expose both main and plugin WebView targets.
      // Android phase 1 minimal mode reports frontend.kind=none/frontendCdp=false and
      // mounts no plugin page, so requireFrontendCdp skips with a gap pending
      // testbed-android-visible-host. A visible host mounts the page through the real
      // frontend's extension_open_view/extension_layout_view path (or a shared
      // deterministic testbed-only open path recorded in contract/fixtures/matrix).
      const cdp = await host.openCdp({target: {plugin: id}})
      expect(cdp.target.id.length).toBeGreaterThan(0)
      const bodyCount = await optionalLocatorCount(cdp.page, 'body')
      if (bodyCount !== undefined) expect(bodyCount).toBeGreaterThan(0)
      const first = await host.captureScreenshot('ui-after-install')
      expect(first.bytes).toBeGreaterThan(0)

      const updated = await host.driver.updateTarget(host.project, '2.0.0')
      expect(updated.resolved[id]).toBe('2.0.0')
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})
      const reloaded = await host.driver.reload(id)
      host.artifacts.event('reload.result', {mode: reloaded.mode})
      await pluginState(host.driver, id).toBeInstalled({version: '2.0.0', enabled: true, active: true})
      const second = await host.captureScreenshot('ui-after-reload')
      expect(second.bytes).toBeGreaterThan(0)

      await host.driver.uninstall(id)
      await pluginState(host.driver, id).toBeAbsent()
    }
  )
})
