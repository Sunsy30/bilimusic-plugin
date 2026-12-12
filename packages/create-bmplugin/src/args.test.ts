import {describe, expect, it} from 'vitest'
import {ScaffoldError} from './errors.js'
import {parseCliArguments, USAGE} from './args.js'

describe('create-bmplugin arguments', () => {
  it('parses the directory, template and flags', () => {
    const parsed = parseCliArguments([
      'my-plugin',
      '--template',
      'react',
      '--minimal',
      '--no-svelte-ai',
      '--no-install',
      '--no-git',
      '--force',
      '--yes'
    ])
    expect(parsed.target).toBe('my-plugin')
    expect(parsed.template).toBe('react')
    expect(parsed.minimal).toBe(true)
    expect(parsed.svelteAi).toBe(false)
    expect(parsed.install).toBe(false)
    expect(parsed.git).toBe(false)
    expect(parsed.force).toBe(true)
    expect(parsed.yes).toBe(true)
  })

  it('splits the platforms list and keeps explicit identity flags', () => {
    const parsed = parseCliArguments([
      '--name',
      '@acme/tool',
      '--id',
      'acme.tool',
      '--platforms',
      'windows, linux',
      '--package-manager',
      'npm'
    ])
    expect(parsed.name).toBe('@acme/tool')
    expect(parsed.id).toBe('acme.tool')
    expect(parsed.platforms).toEqual(['windows', 'linux'])
    expect(parsed.packageManager).toBe('npm')
    expect(parsed.svelteAi).toBeUndefined()
    expect(parsed.target).toBeUndefined()
  })

  it('rejects unknown options with usage', () => {
    expect(() => parseCliArguments(['--unknown'])).toThrow(ScaffoldError)
    expect(() => parseCliArguments(['--unknown'])).toThrow(/Usage: create-bmplugin/u)
  })

  it('documents standard-preact as the default template', () => {
    expect(USAGE).toContain('standard-preact (default)')
    expect(USAGE).not.toMatch(/vanilla-ts, react, vue, svelte/u)
  })

  it('accepts one positional directory only', () => {
    expect(() => parseCliArguments(['first', 'second'])).toThrow(/one directory/u)
  })
})
