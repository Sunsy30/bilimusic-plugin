import {describe, expect} from 'vitest'
import {PATCH_INSTALL_CONTRACT_BASIS, pluginState} from '../fixtures/driver.js'
import {realHostConfigured, realHostTestOptions, test} from '../fixtures/real-host.js'

const configured = realHostConfigured()
const DEPENDENCY_ID = 'e2e.dep'

function sorted(values: readonly string[]): string[] {
  return [...values].sort((left, right) => left.localeCompare(right))
}

describe('real testbed host patchInstall e2e (gap when no real-host target is configured)', () => {
  test.skipIf(!configured)(
    'full-flow/patch-install: remove, override and repeat direct dependencies',
    realHostTestOptions(),
    async ({realHost: host, skip}) => {
      if (host.targetKind !== 'local') {
        const reason =
          'patchInstall is implemented by the Windows R1 testbed stack; Android phase 1 minimal host does not expose it'
        host.artifacts.gap('patch-install-host', reason)
        host.artifacts.markSkipped()
        skip(reason)
      }
      const id = host.project.id
      const dependencyPath = host.project.localDependencyPath(DEPENDENCY_ID)
      host.artifacts.event('contract.basis', {patchInstall: PATCH_INSTALL_CONTRACT_BASIS})

      await host.project.writeBuild('1.0.0', {
        dependencies: [{id: DEPENDENCY_ID, range: '^1.0.0'}]
      })
      await host.project.addLocalDependency({id: DEPENDENCY_ID, version: '1.0.0'})

      const beforeInstall = await host.driver.expectTestbedError('patch.stale.before-install', () =>
        host.driver.patchInstall()
      )
      expect(beforeInstall.code).toBe('stale_context')

      const installed = await host.driver.install()
      expect(installed.changed).toBe(true)
      expect(installed.resolved).toEqual({[id]: '1.0.0', [DEPENDENCY_ID]: '1.0.0'})
      expect(sorted(installed.snapshot.active)).toEqual(sorted([id, DEPENDENCY_ID]))
      await pluginState(host.driver, id).toBeInstalled({version: '1.0.0', enabled: true, active: true})
      await pluginState(host.driver, DEPENDENCY_ID).toBeInstalled({
        version: '1.0.0',
        enabled: true,
        active: true
      })

      // The initial install record has no patched dependency map, so the host
      // derives old direct dependencies from the target manifest.
      const removedInitial = await host.driver.patchInstall({remove: [DEPENDENCY_ID]})
      expect(removedInitial.changed).toBe(true)
      expect(removedInitial.plan.packages.map(item => item.id)).toEqual([id])
      expect(removedInitial.resolved).toEqual({[id]: '1.0.0'})
      expect(removedInitial.snapshot.installed.map(item => item.id)).toEqual([id])
      expect(removedInitial.snapshot.active).toEqual([id])
      await pluginState(host.driver, DEPENDENCY_ID).toBeAbsent()
      await pluginState(host.driver, id).toBeInstalled({version: '1.0.0', enabled: true, active: true})

      await host.project.writeDependencyBuild(DEPENDENCY_ID, '2.0.0')
      const override = {[DEPENDENCY_ID]: {range: '^2.0.0', path: dependencyPath}}
      const patched = await host.driver.patchInstall({override})
      expect(patched.changed).toBe(true)
      expect(sorted(patched.plan.packages.map(item => item.id))).toEqual(sorted([id, DEPENDENCY_ID]))
      expect(patched.resolved).toEqual({[id]: '1.0.0', [DEPENDENCY_ID]: '2.0.0'})
      expect(sorted(patched.snapshot.active)).toEqual(sorted([id, DEPENDENCY_ID]))
      await pluginState(host.driver, DEPENDENCY_ID).toBeInstalled({
        version: '2.0.0',
        enabled: true,
        active: true
      })
      await pluginState(host.driver, id).toBeInstalled({version: '1.0.0', enabled: true, active: true})

      const repeated = await host.driver.patchInstall({override})
      expect(repeated.changed).toBe(false)
      expect(repeated.resolved).toEqual({[id]: '1.0.0', [DEPENDENCY_ID]: '2.0.0'})

      // Once the record stores the patched dependency map, removal uses the record.
      const removedPatched = await host.driver.patchInstall({remove: [DEPENDENCY_ID]})
      expect(removedPatched.changed).toBe(true)
      expect(removedPatched.plan.packages.map(item => item.id)).toEqual([id])
      expect(removedPatched.resolved).toEqual({[id]: '1.0.0'})
      expect(removedPatched.snapshot.installed.map(item => item.id)).toEqual([id])
      expect(removedPatched.snapshot.active).toEqual([id])
      await pluginState(host.driver, DEPENDENCY_ID).toBeAbsent()

      const uninstalled = await host.driver.uninstall(id)
      expect(uninstalled).toEqual({ok: true, id})
      await pluginState(host.driver, id).toBeAbsent()
      const afterUninstall = await host.driver.expectTestbedError('patch.stale.after-uninstall', () =>
        host.driver.patchInstall()
      )
      expect(afterUninstall.code).toBe('stale_context')
    }
  )
})
