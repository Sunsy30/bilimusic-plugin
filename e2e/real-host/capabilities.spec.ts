import {describe, expect} from 'vitest'
import {realHostConfigured, realHostTestOptions, test} from '../fixtures/real-host.js'

const configured = realHostConfigured()
const CAPABILITY_KEYS = ['executablePlugins', 'blob', 'mcp', 'eval', 'audit', 'frontendCdp'] as const

describe('real testbed host capability honesty e2e (gap when no real-host target is configured)', () => {
  test.skipIf(!configured)(
    'capabilities/honesty: disabled APIs report false capability and unsupported_capability',
    realHostTestOptions(),
    async ({realHost: host}) => {
      const capabilities = host.hello.capabilities
      for (const key of CAPABILITY_KEYS) {
        expect(typeof capabilities[key]).toBe('boolean')
      }
      host.artifacts.event('capabilities.observed', capabilities)

      // C1 (host PR #534): the Windows testbed derives its capability bits from
      // the platform adapter and reports executablePlugins=true while keeping
      // frontend.kind=none/frontendCdp=false. The Android phase 1 minimal host
      // still reports all six bits false.
      expect(capabilities.frontendCdp).toBe(host.hello.frontend.kind === 'cdp')
      if (host.targetKind === 'local') {
        expect(capabilities.executablePlugins).toBe(true)
      }

      if (capabilities.eval === false) {
        const error = await host.driver.expectTestbedError('capabilities.eval.unsupported', () =>
          host.session.eval('1 + 1')
        )
        expect(error.code).toBe('unsupported_capability')
        host.artifacts.event('capabilities.eval.rejected', {code: error.code})
      } else {
        host.artifacts.event('capabilities.eval.enabled', {})
      }

      if (capabilities.frontendCdp === false || host.hello.frontend.kind !== 'cdp') {
        const error = await host.driver.expectTestbedError('capabilities.cdp.unavailable', () =>
          host.testbed.cdp.config()
        )
        expect(error.code).toBe('cdp_unavailable')
        host.artifacts.event('capabilities.cdp.rejected', {code: error.code})
      } else {
        const config = await host.testbed.cdp.config()
        host.artifacts.event('capabilities.cdp.enabled', {targets: config.targets.length})
        await config.close()
      }
    }
  )
})
