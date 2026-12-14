import {describe, expect, it} from 'vitest'
import {
  integrityOf,
  isSemver,
  parseReleaseTag,
  pollRegistryIntegrity,
  releaseTagName,
  renderReadme,
  repositorySlug,
  tarballName,
  unscopedName,
  verifyReleaseTag,
  verifyRepositoryUrl,
  workspaceDependencies
} from './npm-package.js'

describe('release tags', () => {
  it('strips the npm scope from the tag name', () => {
    expect(unscopedName('@bilimusic/vite-bmplugin')).toBe('vite-bmplugin')
    expect(unscopedName('bmfts')).toBe('bmfts')
    expect(unscopedName('@sunsy30-repo/bmfts')).toBe('bmfts')
    expect(releaseTagName('@bilimusic/vite-bmplugin', '0.1.0')).toBe('vite-bmplugin-v0.1.0')
    expect(releaseTagName('bmfts', '0.3.0')).toBe('bmfts-v0.3.0')
    expect(releaseTagName('@sunsy30-repo/bmfts', '0.4.0')).toBe('bmfts-v0.4.0')
  })

  it('parses a tag back into prefix and version', () => {
    expect(parseReleaseTag('vite-bmplugin-v0.1.0')).toEqual({prefix: 'vite-bmplugin', version: '0.1.0'})
    expect(parseReleaseTag('bmfts-minisearch-v1.2.3-rc.1')).toEqual({
      prefix: 'bmfts-minisearch',
      version: '1.2.3-rc.1'
    })
  })

  it('validates semver without a regular expression', () => {
    expect(isSemver('0.1.0')).toBe(true)
    expect(isSemver('1.2.3-rc.1')).toBe(true)
    expect(isSemver('1.2.3+build.7')).toBe(true)
    expect(isSemver('01.2.3')).toBe(false)
    expect(isSemver('1.2')).toBe(false)
    expect(isSemver('1.2.3-')).toBe(false)
  })

  it('rejects tags without a semver version', () => {
    expect(parseReleaseTag('vite-bmplugin-v0.1')).toBeUndefined()
    expect(parseReleaseTag('vite-bmplugin-0.1.0')).toBeUndefined()
    expect(parseReleaseTag('v0.1.0')).toBeUndefined()
  })

  it('accepts only the tag that names the package version', () => {
    expect(() => verifyReleaseTag('bmfts', '0.3.0', 'bmfts-v0.3.0')).not.toThrow()
    expect(() => verifyReleaseTag('bmfts', '0.3.0', 'bmfts-v0.3.1')).toThrow(
      'tag bmfts-v0.3.1 does not match bmfts@0.3.0; expected tag bmfts-v0.3.0'
    )
    expect(() => verifyReleaseTag('@bilimusic/vite-bmplugin', '0.1.0', 'bmfts-v0.3.0')).toThrow(
      'expected tag vite-bmplugin-v0.1.0'
    )
  })
})

describe('registry integrity polling', () => {
  it('returns a match without waiting when the registry already exposes it', () => {
    let waits = 0
    expect(
      pollRegistryIntegrity(
        'sha512-ok',
        () => 'sha512-ok',
        () => {
          waits += 1
        }
      )
    ).toEqual({
      status: 'match'
    })
    expect(waits).toBe(0)
  })

  it('waits through undefined metadata until the value propagates', () => {
    const reads: (string | undefined)[] = [undefined, undefined, 'sha512-ok']
    let waits = 0
    expect(
      pollRegistryIntegrity(
        'sha512-ok',
        () => reads.shift(),
        () => {
          waits += 1
        },
        5
      )
    ).toEqual({status: 'match'})
    expect(waits).toBe(2)
  })

  it('fails a real mismatch without waiting', () => {
    let waits = 0
    expect(
      pollRegistryIntegrity(
        'sha512-ok',
        () => 'sha512-other',
        () => {
          waits += 1
        }
      )
    ).toEqual({status: 'mismatch', published: 'sha512-other'})
    expect(waits).toBe(0)
  })

  it('reports pending after the propagation attempts run out', () => {
    let waits = 0
    expect(
      pollRegistryIntegrity(
        'sha512-ok',
        () => undefined,
        () => {
          waits += 1
        },
        3
      )
    ).toEqual({status: 'pending'})
    expect(waits).toBe(3)
  })
})

describe('publish metadata', () => {
  it('requires repository.url to point at the releasing repository', () => {
    const manifest = {repository: {url: 'git+https://github.com/Sunsy30/bilimusic-plugin.git'}}
    expect(() => verifyRepositoryUrl(manifest, 'Sunsy30/bilimusic-plugin')).not.toThrow()
    expect(() => verifyRepositoryUrl(manifest, 'licpp/BiliMusic-Desktop')).toThrow(
      'repository.url is git+https://github.com/Sunsy30/bilimusic-plugin.git; ' +
        'expected git+https://github.com/licpp/BiliMusic-Desktop.git'
    )
  })

  it('formats sha512 integrity the way npm records dist.integrity', () => {
    expect(integrityOf(Buffer.from('hello'))).toBe(
      'sha512-m3HSJL1i83hdltRq0+o9czGb+8KJDKra4t/3JRlnPKcjI8PZm6XBHXx6zG4UuMXaDEZjR1wuXDre9G9zvN7AQw=='
    )
  })

  it('finds workspace ranges that must be rewritten before publishing', () => {
    expect(
      workspaceDependencies({
        dependencies: {bmfts: 'workspace:^', minisearch: '7.2.0'},
        devDependencies: {'@bilimusic/plugin-sdk': 'workspace:*'},
        optionalDependencies: {}
      })
    ).toEqual(['@bilimusic/plugin-sdk', 'bmfts'])
  })

  it('names the tarball like npm pack does for scoped packages', () => {
    expect(tarballName('@bilimusic/vite-bmplugin', '0.1.0')).toBe('bilimusic-vite-bmplugin-0.1.0.tgz')
    expect(tarballName('bmfts', '0.3.0')).toBe('bmfts-0.3.0.tgz')
    expect(tarballName('@sunsy30-repo/bmfts', '0.4.0')).toBe('sunsy30-repo-bmfts-0.4.0.tgz')
  })
})

describe('readme rendering', () => {
  const values = {
    name: 'bmfts',
    version: '0.3.0',
    tag: 'bmfts-v0.3.0',
    tarball: 'bmfts-0.3.0.tgz',
    repository: 'Sunsy30/bilimusic-plugin'
  }

  it('fills install placeholders with the release version and URL', () => {
    const readme = [
      'pnpm add bmfts@{{version}}',
      'pm install {{release-url}}',
      '{{package}} {{tag}} {{tarball}} {{repository}}'
    ].join('\n')
    expect(renderReadme(readme, values)).toBe(
      [
        'pnpm add bmfts@0.3.0',
        'pm install https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-v0.3.0/bmfts-0.3.0.tgz',
        'bmfts bmfts-v0.3.0 bmfts-0.3.0.tgz Sunsy30/bilimusic-plugin'
      ].join('\n')
    )
  })

  it('fills references to other public packages with their own release URLs', () => {
    const readme = "  '@sunsy30-repo/bmfts': '{{bmfts.release-url}}' @{{bmfts.version}}"
    expect(renderReadme(readme, {...values, packages: [{name: '@sunsy30-repo/bmfts', version: '0.4.1'}]})).toBe(
      "  '@sunsy30-repo/bmfts': 'https://github.com/Sunsy30/bilimusic-plugin/releases/download/bmfts-v0.4.1/sunsy30-repo-bmfts-0.4.1.tgz' @0.4.1"
    )
  })

  it('leaves unknown placeholders untouched so typos stay visible', () => {
    expect(renderReadme('{{version}} {{unknown}}', values)).toBe('0.3.0 {{unknown}}')
  })

  it('reads the repository slug from repository.url', () => {
    expect(repositorySlug({repository: {url: 'git+https://github.com/Sunsy30/bilimusic-plugin.git'}})).toBe(
      'Sunsy30/bilimusic-plugin'
    )
    expect(repositorySlug({repository: {url: 'https://github.com/Sunsy30/bilimusic-plugin.git'}})).toBe(
      'Sunsy30/bilimusic-plugin'
    )
    expect(repositorySlug({repository: {url: 'https://example.com/fork.git'}})).toBeUndefined()
    expect(repositorySlug({})).toBeUndefined()
  })
})
