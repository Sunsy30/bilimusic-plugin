import {describe, expect, it} from 'vitest'
import type {MarketplaceMetadata} from '../config.js'
import {resolveMarketplaceMetadata} from './metadata.js'

const marketplace: MarketplaceMetadata = {category: 'tool'}
const base = {
  name: 'now-playing',
  description: 'Now playing',
  repository: 'https://github.com/example/now-playing',
  homepage: 'https://example.com/issues'
}

function resolve(packageJson: unknown, overrides: Partial<MarketplaceMetadata> = {}) {
  return resolveMarketplaceMetadata({...marketplace, ...overrides}, packageJson)
}

describe('resolveMarketplaceMetadata', () => {
  it('infers fields from package.json', () => {
    expect(
      resolve({
        ...base,
        name: '@example/now-playing',
        keywords: ['player', 'lyrics'],
        repository: 'git+https://github.com/example/now-playing.git',
        bugs: {url: 'https://github.com/example/now-playing/issues'}
      })
    ).toEqual({
      name: '@example/now-playing',
      description: 'Now playing',
      category: 'tool',
      keywords: ['player', 'lyrics'],
      repository: 'https://github.com/example/now-playing',
      supportUrl: 'https://github.com/example/now-playing/issues'
    })
  })

  it('prefers explicit values and defaults missing keywords to []', () => {
    const result = resolve(base, {
      name: 'Market name',
      description: 'Market description',
      keywords: ['market'],
      repository: 'https://github.com/market/repo',
      supportUrl: 'https://github.com/market/repo/issues'
    })
    expect(result).toMatchObject({
      name: 'Market name',
      description: 'Market description',
      keywords: ['market'],
      repository: 'https://github.com/market/repo',
      supportUrl: 'https://github.com/market/repo/issues'
    })
    expect(resolve(base).keywords).toEqual([])
  })

  it('normalizes git, ssh and shorthand repository URLs', () => {
    const cases: Array<[string, string]> = [
      ['git+https://github.com/example/now-playing.git#main', 'https://github.com/example/now-playing'],
      ['https://github.com/example/now-playing.git/', 'https://github.com/example/now-playing'],
      ['git@github.com:example/now-playing.git', 'https://github.com/example/now-playing'],
      ['ssh://git@gitlab.com/example/now-playing.git', 'https://gitlab.com/example/now-playing'],
      ['git://github.com/example/now-playing.git', 'https://github.com/example/now-playing'],
      ['github:example/now-playing.git', 'https://github.com/example/now-playing'],
      ['bitbucket:example/now-playing', 'https://bitbucket.org/example/now-playing']
    ]
    for (const [repository, expected] of cases) expect(resolve({...base, repository}).repository).toBe(expected)
    expect(
      resolve({
        ...base,
        repository: {url: 'https://github.com/example/monorepo.git', directory: './packages/now playing'}
      }).repository
    ).toBe('https://github.com/example/monorepo/tree/HEAD/packages/now%20playing')
  })

  it('rejects unsafe, ambiguous or unsupported repository values', () => {
    for (const repository of [
      'example/now-playing',
      // eslint-disable-next-line sonarjs/no-clear-text-protocols -- asserting http is rejected
      'http://github.com/example/now-playing',
      'https://user@github.com/example/now-playing',
      'https://github.com:8443/example/now-playing',
      'https://localhost/example/now-playing',
      'https://127.0.0.1/example/now-playing'
    ]) {
      expect(() => resolve({...base, repository})).toThrow(/repository/)
    }
    expect(() =>
      resolve({...base, repository: {url: 'https://gitlab.com/example/now-playing', directory: 'packages/plugin'}})
    ).toThrow(/directory is only supported for github.com/)
  })

  it('reports missing required fields with their sources', () => {
    expect(() => resolve({...base, name: undefined})).toThrow(/package.json.name/)
    expect(() => resolve({...base, description: undefined})).toThrow(/package.json.description/)
    expect(() => resolve({...base, repository: undefined})).toThrow(/marketplace.repository/)
    expect(() => resolveMarketplaceMetadata(undefined, base)).toThrow(/must declare marketplace/)
  })

  it('falls back from bugs to homepage and refuses a repository URL as support', () => {
    expect(resolve({...base, bugs: base.repository}).supportUrl).toBe('https://example.com/issues')
    expect(resolve({...base, bugs: 'https://github.com/example/now-playing/issues'}).supportUrl).toBe(
      'https://github.com/example/now-playing/issues'
    )
    expect(() => resolve({...base, homepage: base.repository})).toThrow(/points at the repository/)
  })

  it('does not silently fall back when bugs is invalid', () => {
    expect(() => resolve({...base, bugs: 'not a url'})).toThrow(/package.json.bugs/)
  })

  it('requires category and enforces registry limits', () => {
    expect(() => resolveMarketplaceMetadata({}, base)).toThrow(/category is required/)
    expect(() => resolve({...base, description: 'x'.repeat(1001)})).toThrow(/at most 1000/)
    expect(() => resolve({...base, keywords: Array.from({length: 21}, () => 'k')})).toThrow(/at most 20/)
  })
})
