import {describe, expect, it} from 'vitest'
import {completionMessage} from './completion.js'
import type {ResolvedOptions} from './options.js'

const BASE: ResolvedOptions = {
  targetDir: '/work/my-plugin',
  template: 'standard-preact',
  name: 'my-plugin',
  id: 'author.my-plugin',
  platforms: ['windows', 'macos', 'linux'],
  packageManager: 'pnpm',
  packageManagerField: 'pnpm@12.26.0',
  minimal: false,
  svelteAi: false,
  install: false,
  git: false,
  force: false
}

function message(overrides: Partial<ResolvedOptions> = {}): string {
  return completionMessage({...BASE, ...overrides}, '/work')
}

describe('completion message', () => {
  it('leads standard pages through build and host installation', () => {
    const text = message()
    expect(text).toContain('cd my-plugin')
    expect(text).toContain('pnpm install')
    expect(text).toContain('pnpm run build')
    expect(text).not.toContain('pnpm run dev')
    expect(text).toContain('BiliMusic renders standard pages')
    expect(text).toContain('dist/plugin/production/author.my-plugin-0.1.0.bmplugin')
    expect(text).toContain('pnpm run plugin:publish')
  })

  it('puts the browser preview first for custom pages', () => {
    const text = message({template: 'svelte'})
    expect(text).toContain('pnpm run dev')
    expect(text).toContain('http://localhost:5173/src/views/home/')
    expect(text).not.toContain('BiliMusic renders standard pages')
    expect(text).toContain('src/views/home/')
  })

  it('omits install when dependencies were installed already', () => {
    const text = message({install: true})
    expect(text).not.toContain('pnpm install')
    expect(text).toContain('pnpm run build')
  })

  it('quotes a target path with spaces or shell characters and omits cd for the current directory', () => {
    expect(message({targetDir: '/work/My Plugin'})).toContain('cd "My Plugin"')
    expect(message({targetDir: '/work/R&D'})).toContain('cd "R&D"')
    expect(message({targetDir: '/work'})).not.toContain('cd ')
  })

  it('uses the workspace commands for the monorepo template', () => {
    const text = message({template: 'monorepo'})
    expect(text).toContain('pnpm run dev')
    expect(text).toContain('packages/example')
    expect(text).toContain('build every plugin package')
    expect(text).toContain('packages/shared/*')
    expect(text).not.toContain('plugin:publish')
  })

  it('covers the view-only template without suggesting examples', () => {
    const text = message({template: 'view-only'})
    expect(text).toContain('pnpm run dev')
    expect(text).toContain('/src/views/home/')
    expect(text).not.toContain('example command, theme, icon theme')
    expect(text).toContain('add commands, themes and icons')
  })

  it('runs the test script through bun instead of the built-in runner', () => {
    const text = message({packageManager: 'bun'})
    expect(text).toContain('bun run test')
    expect(text).not.toContain('  bun test')
    expect(text).toContain('bun run build')
  })

  it('keeps the examples advice out of minimal projects', () => {
    const text = message({minimal: true})
    expect(text).not.toContain('example command, theme, icon theme')
    expect(text).toContain('manifest.permissions')
  })
})
