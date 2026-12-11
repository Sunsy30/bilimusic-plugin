import {describe, expect, it} from 'vitest'
import {releaseTagName as packageTagName} from './npm-package.js'
import {RELEASE_UNITS, pendingReleases, releaseTagName, unscopedName, type ReleaseCandidate} from './release-train.js'

const versions = new Map([
  ['bmfts', '0.3.0'],
  ['bmfts-minisearch', '0.5.0'],
  ['@bilimusic/vite-bmplugin', '0.1.0'],
  ['create-bmplugin', '0.1.0']
])

function candidate(name: string, onNpm: boolean, tagExists: boolean): ReleaseCandidate {
  const unit = RELEASE_UNITS.find(candidate => candidate.name === name)
  const version = versions.get(name)
  if (unit === undefined || version === undefined) throw new Error(`unknown package ${name}`)
  return {
    name,
    version,
    tag: releaseTagName(name, version),
    workflow: unit.workflow,
    onNpm,
    tagExists
  }
}

describe('release train', () => {
  it('lists the packages in dependency order', () => {
    expect(RELEASE_UNITS.map(unit => unit.name)).toEqual([
      'bmfts',
      'bmfts-minisearch',
      '@bilimusic/vite-bmplugin',
      'create-bmplugin'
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

  it('skips packages that are on npm and already tagged', () => {
    const candidates = [
      candidate('bmfts', true, true),
      candidate('bmfts-minisearch', false, false),
      candidate('@bilimusic/vite-bmplugin', true, true)
    ]
    expect(pendingReleases(candidates).map(entry => entry.name)).toEqual(['bmfts-minisearch'])
  })

  it('keeps a published version that still needs its release asset', () => {
    const candidates = [candidate('bmfts', true, false), candidate('bmfts-minisearch', true, true)]
    expect(pendingReleases(candidates).map(entry => entry.name)).toEqual(['bmfts'])
  })

  it('keeps an unpublished version even when its tag already exists', () => {
    const candidates = [candidate('bmfts', false, true)]
    expect(pendingReleases(candidates).map(entry => entry.name)).toEqual(['bmfts'])
  })

  it('preserves dependency order', () => {
    const candidates = RELEASE_UNITS.map(unit => candidate(unit.name, false, false))
    expect(pendingReleases(candidates).map(entry => entry.name)).toEqual(RELEASE_UNITS.map(unit => unit.name))
  })
})
