import {readFileSync} from 'node:fs'
import {describe, expect, it} from 'vitest'
import {TOOLCHAIN_PINS} from './pins.js'

function packageJson(relativePath: string): {version?: string; engines?: {node?: string}; packageManager?: string} {
  return JSON.parse(readFileSync(new URL(relativePath, import.meta.url), 'utf8')) as {
    version?: string
    engines?: {node?: string}
    packageManager?: string
  }
}

function dependencyVersions(packagePath: string): Map<string, string> {
  const contents = JSON.parse(readFileSync(new URL(packagePath, import.meta.url), 'utf8')) as {
    dependencies?: Record<string, string>
  }
  return new Map(Object.entries(contents.dependencies ?? {}))
}

describe('scaffold pins', () => {
  it('match the toolchain packages this monorepo installs', () => {
    expect(packageJson('../node_modules/@bilimusic/plugin-sdk/package.json').version).toBe(TOOLCHAIN_PINS.sdk)
    expect(packageJson('../node_modules/@bilimusic/plugin-tools/package.json').version).toBe(TOOLCHAIN_PINS.tools)
    expect(packageJson('../node_modules/@bilimusic/plugin-ui/package.json').version).toBe(TOOLCHAIN_PINS.ui)
    expect(packageJson('../node_modules/vite/package.json').version).toBe(TOOLCHAIN_PINS.vite)
    expect(packageJson('../node_modules/vitest/package.json').version).toBe(TOOLCHAIN_PINS.vitest)
    expect(packageJson('../node_modules/typescript/package.json').version).toBe(TOOLCHAIN_PINS.typescript)
    expect(packageJson('../node_modules/@types/node/package.json').version).toBe(TOOLCHAIN_PINS.nodeTypes)
    expect(packageJson('../node_modules/@bilimusic/vite-bmplugin/package.json').version).toBe(
      TOOLCHAIN_PINS.viteBmplugin
    )
  })

  it('forward the adapter engine range and the repository package manager pin', () => {
    const adapter = packageJson('../node_modules/@bilimusic/vite-bmplugin/package.json')
    expect(adapter.engines?.node).toBe(TOOLCHAIN_PINS.node)
    expect(packageJson('../../../package.json').packageManager).toBe(TOOLCHAIN_PINS.packageManager)
  })

  it('use versions that match the adapter and core dependencies', () => {
    const adapter = dependencyVersions('../node_modules/@bilimusic/vite-bmplugin/package.json')
    expect(adapter.get('@bilimusic/plugin-sdk')).toBe(TOOLCHAIN_PINS.sdk)
    expect(adapter.get('@bilimusic/plugin-tools')).toBe(TOOLCHAIN_PINS.tools)
  })

  it('pin preact exactly in the installed toolchain and the adapter dependency', () => {
    expect(packageJson('../node_modules/preact/package.json').version).toBe(TOOLCHAIN_PINS.preact)
    const adapter = dependencyVersions('../node_modules/@bilimusic/vite-bmplugin/package.json')
    expect(adapter.get('preact')).toBe(TOOLCHAIN_PINS.preact)
  })
})
