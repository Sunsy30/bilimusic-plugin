import {describe, expect, it} from 'vitest'
import {createSettings} from '../src/settings/editor.ts'
import {DEFAULT_DRAFT} from '../src/settings/defaults.ts'

describe('settings editor', () => {
  it('echoes the whole draft after a field change', () => {
    const settings = createSettings()
    const state = settings.change({field: 'id', value: 'notes-2026'})
    expect(state.draft.id).toBe('notes-2026')
    expect(state.draft.maxChars).toBe(DEFAULT_DRAFT.maxChars)
    expect(state.error).toBe('')
    expect(state.output).toBe('')
  })

  it('ignores unknown fields and non-string values', () => {
    const settings = createSettings()
    const state = settings.change({field: 'bogus', value: 'x'} as never)
    expect(state.draft).toEqual(DEFAULT_DRAFT)
    const wrong = settings.change({field: 'id', value: 7} as never)
    expect(wrong.draft.id).toBe(DEFAULT_DRAFT.id)
  })

  it('ignores kind coming through the textual field action', () => {
    const settings = createSettings()
    const state = settings.change({field: 'kind', value: 'http'} as never)
    expect(state.draft.kind).toBe('manual')
  })

  it('normalizes the kind and rejects unknown kinds', () => {
    const settings = createSettings()
    expect(settings.kind('http').draft.kind).toBe('http')
    expect(settings.kind('ftp').draft.kind).toBe('manual')
  })

  it('returns the normalized config as JSON when valid', () => {
    const settings = createSettings()
    settings.change({field: 'id', value: 'notes-2026'})
    const state = settings.submit()
    expect(state.error).toBe('')
    expect(JSON.parse(state.output)).toMatchObject({
      id: 'notes-2026',
      kind: 'manual',
      chunk: {maxChars: 1200, overlap: 120},
      enabled: true
    })
  })

  it('reports validation errors and clears stale output', () => {
    const settings = createSettings()
    settings.change({field: 'maxChars', value: '100'})
    const state = settings.submit()
    expect(state.error).toContain('source.chunk.maxChars')
    expect(state.output).toBe('')
  })

  it('resets the draft and bumps the revision so cached inputs are rebuilt', () => {
    const settings = createSettings()
    settings.change({field: 'title', value: 'changed'})
    const before = settings.submit().revision
    const state = settings.reset()
    expect(state.draft).toEqual(DEFAULT_DRAFT)
    expect(state.revision).toBe(before + 1)
    expect(state.error).toBe('')
  })
})
