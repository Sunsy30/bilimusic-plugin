import {describe, expect, it} from 'vitest'
import {
  CATEGORIES,
  changedDirectories,
  findSection,
  needsEntry,
  parseChangelog,
  renderNotes,
  validateChangelog,
  verifyRelease
} from './changelog.js'

const sample = `# Changelog

## [Unreleased]

### Added
- A new feature that is not released yet.

## [0.2.0] - 2026-12-13

### Added
- Standard views are discovered from src/views.

### Fixed
- Skip test and underscore files when scanning flat views.

## [0.1.0] - 2026-12-01

### Added
- First release.
`

describe('changelog parsing', () => {
  it('reads each version section with its date and body', () => {
    const sections = parseChangelog(sample)
    expect(sections.map(section => section.version)).toEqual(['Unreleased', '0.2.0', '0.1.0'])
    expect(findSection(sample, '0.2.0')?.date).toBe('2026-12-13')
    expect(findSection(sample, '0.2.0')?.body).toContain('### Fixed')
    expect(findSection(sample, 'Unreleased')?.date).toBeUndefined()
  })

  it('rejects duplicate versions and unknown categories', () => {
    const duplicate = `## [0.1.0] - 2026-12-01\n\n### Added\n- one\n\n## [0.1.0] - 2026-12-02\n\n### Added\n- two\n`
    expect(validateChangelog(duplicate).join('\n')).toContain('more than one [0.1.0]')
    const unknown = `## [0.1.0] - 2026-12-01\n\n### Improvements\n- one\n`
    expect(validateChangelog(unknown).join('\n')).toContain(`use ${CATEGORIES.join(', ')}`)
  })

  it('requires a date and at least one entry for a released version', () => {
    expect(validateChangelog('## [0.1.0]\n\n### Added\n- one\n').join('\n')).toContain('release date')
    expect(validateChangelog('## [0.1.0] - 2026-12-01\n\n### Added\n').join('\n')).toContain('no change entries')
  })
})

describe('changed package detection', () => {
  it('ignores changelogs, docs and tests when deciding whether an entry is required', () => {
    expect(needsEntry('CHANGELOG.md')).toBe(false)
    expect(needsEntry('README.md')).toBe(false)
    expect(needsEntry('tests/settings.test.ts')).toBe(false)
    expect(needsEntry('src/index.ts')).toBe(true)
    expect(needsEntry('package.json')).toBe(true)
  })

  it('does not treat a changelog-only diff as a package change', () => {
    expect(changedDirectories('packages/fts/CHANGELOG.md\npackages/bmfts-minisearch/CHANGELOG.md\n')).toEqual(new Map())
    expect([...changedDirectories('packages/fts/src/index.ts\n').keys()]).toEqual(['packages/fts'])
  })
})

describe('release verification', () => {
  it('accepts the section that matches the released version', () => {
    expect(verifyRelease(sample, '0.2.0')).toEqual([])
  })

  it('fails when the version has no section or the section is empty', () => {
    expect(verifyRelease(sample, '0.3.0').join('\n')).toContain('no [0.3.0] section')
    const empty = `## [0.3.0] - 2026-12-13\n\n### Added\n`
    expect(verifyRelease(empty, '0.3.0').join('\n')).toContain('no change entries')
  })
})

describe('release notes', () => {
  it('adds install instructions, the tarball URL and the changelog link', () => {
    const notes = renderNotes({
      packageName: '@bilimusic/vite-bmplugin',
      version: '0.2.0',
      body: '### Added\n- Discovery.',
      repository: 'Sunsy30/bilimusic-plugin',
      relativeDirectory: 'packages/vite-bmplugin'
    })
    expect(notes).toContain('## Changes')
    expect(notes).toContain('### Added\n- Discovery.')
    expect(notes).toContain('npm install --save-dev @bilimusic/vite-bmplugin@0.2.0')
    expect(notes).toContain(
      'https://github.com/Sunsy30/bilimusic-plugin/releases/download/vite-bmplugin-v0.2.0/bilimusic-vite-bmplugin-0.2.0.tgz'
    )
    expect(notes).toContain('https://github.com/Sunsy30/bilimusic-plugin/blob/main/packages/vite-bmplugin/CHANGELOG.md')
  })

  it('installs runtime packages without the dev flag', () => {
    const notes = renderNotes({
      packageName: '@sunsy30-repo/bmfts',
      version: '0.4.1',
      body: '### Fixed\n- A bug.',
      relativeDirectory: 'packages/fts'
    })
    expect(notes).toContain('npm install @sunsy30-repo/bmfts@0.4.1')
  })
})
