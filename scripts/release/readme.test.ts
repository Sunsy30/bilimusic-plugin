import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'
import {
  applyInstallExamples,
  NPM_BLOCK,
  README_PATH,
  renderInstallExamples,
  TARBALL_BLOCK,
  workspaceInstallExamples
} from './readme.js'

const root = fileURLToPath(new URL('../..', import.meta.url))
const examples = [
  {name: '@sunsy30-repo/bmfts', version: '1.2.3', dev: false},
  {name: '@bilimusic/vite-bmplugin', version: '0.0.9', dev: true}
]

describe('README install examples', () => {
  it('renders npm and pnpm commands with the current versions', () => {
    const rendered = renderInstallExamples(examples, 'owner/repo')
    expect(rendered.npm).toContain('pnpm add @sunsy30-repo/bmfts@^1.2.3')
    expect(rendered.npm).toContain('pnpm add -D @bilimusic/vite-bmplugin@^0.0.9')
    expect(rendered.npm).toContain('npm install @sunsy30-repo/bmfts@^1.2.3')
    expect(rendered.npm).toContain('npm install --save-dev @bilimusic/vite-bmplugin@^0.0.9')
  })

  it('renders tarball URLs from the release tag and the packed file name', () => {
    const rendered = renderInstallExamples(examples, 'owner/repo')
    expect(rendered.tarball).toContain(
      'pnpm add https://github.com/owner/repo/releases/download/bmfts-v1.2.3/sunsy30-repo-bmfts-1.2.3.tgz'
    )
    expect(rendered.tarball).toContain(
      'npm install --save-dev https://github.com/owner/repo/releases/download/vite-bmplugin-v0.0.9/bilimusic-vite-bmplugin-0.0.9.tgz'
    )
  })

  it('replaces only the marked blocks and is idempotent', () => {
    const readme = `${NPM_BLOCK.start}\nold\n${NPM_BLOCK.end}\nkeep\n${TARBALL_BLOCK.start}\nold\n${TARBALL_BLOCK.end}\n`
    const rendered = applyInstallExamples(readme, {npm: 'new-npm', tarball: 'new-tarball'})
    expect(rendered).toContain('keep')
    expect(rendered).toContain('new-npm')
    expect(rendered).toContain('new-tarball')
    expect(rendered).not.toContain('old')
    expect(applyInstallExamples(rendered, {npm: 'new-npm', tarball: 'new-tarball'})).toBe(rendered)
  })

  it('fails loudly when a marker is missing', () => {
    expect(() => applyInstallExamples('no markers here', {npm: 'a', tarball: 'b'})).toThrow(/install:npm:start/u)
  })

  it('keeps the committed README in sync with the workspace versions', () => {
    const manifest = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')) as {
      repository?: {url?: string}
    }
    const url = manifest.repository?.url ?? ''
    const repository = url.slice(url.indexOf('github.com/') + 'github.com/'.length, -'.git'.length)
    const readme = readFileSync(README_PATH, 'utf8')
    expect(applyInstallExamples(readme, renderInstallExamples(workspaceInstallExamples(root), repository))).toBe(readme)
  })
})
