import {describe, expect, it} from 'vitest'
import type {PluginManifest} from './contract.js'
import {assertPackageLayout} from './package-archive.js'

function manifest(overrides: Partial<PluginManifest> = {}): PluginManifest {
  return {
    format: 'bmplugin/1',
    id: 'author.tool',
    version: '1.0.0',
    hostApiVersion: 2,
    minAppVersion: '0.5.2',
    platforms: ['windows'],
    entry: 'code/main.js',
    permissions: [],
    ...overrides
  }
}

function files(...paths: string[]): Map<string, Uint8Array> {
  return new Map(paths.map(path => [path, new Uint8Array()]))
}

describe('assertPackageLayout', () => {
  it('accepts the fixed package layout with declared entries', () => {
    const value = manifest({
      contributes: {
        themes: [{id: 'ocean', title: 'Ocean', entry: 'themes/ocean.json'}],
        iconThemes: [{id: 'atom', title: 'Atom', entry: 'icons/atom.json'}]
      }
    })
    expect(() =>
      assertPackageLayout(
        files('manifest.json', 'code/main.js', 'themes/ocean.json', 'icons/atom.json', 'assets/logo.png'),
        value
      )
    ).not.toThrow()
  })

  it('rejects files outside the five resource directories', () => {
    expect(() => assertPackageLayout(files('manifest.json', 'code/main.js', 'LICENSE'), manifest())).toThrow(
      /Unexpected package path: LICENSE/
    )
  })

  it('rejects code/main.js when manifest.entry is null', () => {
    expect(() => assertPackageLayout(files('manifest.json', 'code/main.js'), manifest({entry: null}))).toThrow(
      /written but manifest.entry is null/
    )
  })

  it('requires the fixed entry path', () => {
    expect(() =>
      assertPackageLayout(files('manifest.json', 'code/main.js'), manifest({entry: 'code/play.js'}))
    ).toThrow(/manifest.entry must be code\/main.js/)
    expect(() => assertPackageLayout(files('manifest.json'), manifest())).toThrow(/Missing plugin entry: code\/main.js/)
  })

  it('requires declared theme resources in the package', () => {
    const value = manifest({
      contributes: {
        themes: [{id: 'ocean', title: 'Ocean', entry: 'themes/ocean.json'}],
        iconThemes: [{id: 'atom', title: 'Atom', entry: 'icons/atom.json'}]
      }
    })
    expect(() => assertPackageLayout(files('manifest.json', 'code/main.js'), value)).toThrow(
      /Missing theme entry: themes\/ocean.json/
    )
  })
})
