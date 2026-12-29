import {describe, expect, it} from 'vitest'
import {releaseTagName as packageTagName} from './npm-package.js'
import {RELEASE_UNITS, pendingReleases, releaseTagName, unscopedName, type ReleaseCandidate} from './release-train.js'

const versions = new Map([
  ['@sunsy30-repo/bmfts', '0.4.0'],
  ['@sunsy30-repo/bmfts-minisearch', '0.6.0'],
  ['@bilimusic/vite-bmplugin', '0.1.0'],
  ['create-bmplugin', '0.1.0'],
  ['@bilimusic/plugin-testbed-client', '0.1.0']
])

function candidate(name: string, onNpm: boolean): ReleaseCandidate {
  const unit = RELEASE_UNITS.find(candidate => candidate.name === name)
  const version = versions.get(name)
  if (unit === undefined || version === undefined) throw new Error(`unknown package ${name}`)
  return {
    name,
    version,
    tag: releaseTagName(name, version),
    workflow: unit.workflow,
    onNpm
  }
}

describe('release train', () => {
  it('lists the packages in dependency order', () => {
    expect(RELEASE_UNITS.map(unit => unit.name)).toEqual([
      '@sunsy30-repo/bmfts',
      '@sunsy30-repo/bmfts-minisearch',
      '@bilimusic/vite-bmplugin',
      'create-bmplugin',
      '@bilimusic/plugin-testbed-client'
    ])
  })

  it('builds the same tags as the per-package release script', () => {
    for (const unit of RELEASE_UNITS) {
      const version = versions.get(unit.name)
      expect(version).toBeDefined()
      expect(releaseTagName(unit.name, version ?? '')).toBe(packageTagName(unit.name, version ?? ''))
    }
    expect(unscopedName('@bilimusic/vite-bmplugin')).toBe('vite-bmplugin')
  })

  it('keeps only packages whose version is not on npm', () => {
    const candidates = [
      candidate('@sunsy30-repo/bmfts', true),
      candidate('@sunsy30-repo/bmfts-minisearch', false),
      candidate('@bilimusic/vite-bmplugin', true),
      candidate('create-bmplugin', false)
    ]
    expect(pendingReleases(candidates).map(entry => entry.name)).toEqual([
      '@sunsy30-repo/bmfts-minisearch',
      'create-bmplugin'
    ])
  })

  it('releases nothing when every version is unchanged', () => {
    const candidates = RELEASE_UNITS.map(unit => candidate(unit.name, true))
    expect(pendingReleases(candidates)).toEqual([])
  })

  it('preserves dependency order', () => {
    const candidates = RELEASE_UNITS.map(unit => candidate(unit.name, false))
    expect(pendingReleases(candidates).map(entry => entry.name)).toEqual(RELEASE_UNITS.map(unit => unit.name))
  })
})
