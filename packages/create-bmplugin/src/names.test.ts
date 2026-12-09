import {describe, expect, it} from 'vitest'
import {defaultPluginId, sanitizePackageName, validatePackageName, validatePluginId} from './names.js'

describe('scaffold names', () => {
  it('sanitizes a directory name into an npm package name', () => {
    expect(sanitizePackageName('My Plugin!')).toBe('my-plugin')
    expect(sanitizePackageName('  --weird  ')).toBe('weird')
    expect(sanitizePackageName('')).toBe('my-plugin')
  })

  it('validates package names, including scoped ones', () => {
    expect(validatePackageName('my-plugin')).toBe('my-plugin')
    expect(validatePackageName('@acme/tool')).toBe('@acme/tool')
    expect(() => validatePackageName('My-Plugin')).toThrow(/lowercase/u)
    expect(() => validatePackageName('@acme')).toThrow(/scope/u)
  })

  it('derives a two-label plugin id', () => {
    expect(defaultPluginId('acme.tool')).toBe('acme.tool')
    expect(defaultPluginId('my-plugin')).toBe('author.my-plugin')
    expect(defaultPluginId('9lives')).toBe('author.plugin-9lives')
    expect(() => defaultPluginId('@acme/tool')).toThrow(/explicit --id/u)
  })

  it('rejects malformed plugin ids', () => {
    expect(validatePluginId('acme.tool')).toBe('acme.tool')
    expect(() => validatePluginId('acme')).toThrow(/author\.tool/u)
    expect(() => validatePluginId('Acme.tool')).toThrow(/author\.tool/u)
    expect(() => validatePluginId('acme.tool.extra')).toThrow(/author\.tool/u)
  })
})
