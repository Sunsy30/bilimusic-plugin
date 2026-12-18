import {describe, expect, it} from 'vitest'
import {dedupeResolvedTracks, dedupeSearchItems, uniqueBy} from '../src/business/dedupe.ts'

describe('business dedupe helpers', () => {
  it('keeps the first item per key and preserves items without a key', () => {
    const entries = [
      {id: 'a', value: 1},
      {id: '', value: 2},
      {id: 'a', value: 3},
      {id: undefined, value: 4},
      {id: 'b', value: 5}
    ]
    expect(uniqueBy(entries, entry => entry.id)).toEqual([
      {id: 'a', value: 1},
      {id: '', value: 2},
      {id: undefined, value: 4},
      {id: 'b', value: 5}
    ])
  })

  it('drops already seen search candidates and returns the updated key list', () => {
    const items = [
      {candidate: 'BV1', title: 'one'},
      {candidate: 'BV2', title: 'two'},
      {candidate: 'BV1', title: 'duplicate'}
    ]
    expect(dedupeSearchItems(['BV0', 'BV1'], items)).toEqual({
      items: [{candidate: 'BV2', title: 'two'}],
      candidates: ['BV0', 'BV1', 'BV2']
    })
  })

  it('keeps duplicate candidates secret to the current call when seen list starts empty', () => {
    const result = dedupeSearchItems(
      [],
      [
        {candidate: 'BV1', title: 'first'},
        {candidate: 'BV1', title: 'second'},
        {candidate: 'BV2', title: 'third'}
      ]
    )
    expect(result.items.map(item => item.title)).toEqual(['first', 'third'])
    expect(result.candidates).toEqual(['BV1', 'BV2'])
  })

  it('dedupes resolved tracks by reference or source key', () => {
    const entries = [
      {ref: 'netease:1', source: 'source-a'},
      {ref: 'netease:1', source: 'source-b'},
      {ref: 'netease:2', source: 'source-a'},
      {ref: 'netease:3', source: 'source-c'}
    ]
    expect(
      dedupeResolvedTracks(
        entries,
        entry => entry.ref,
        entry => entry.source
      )
    ).toEqual([
      {ref: 'netease:1', source: 'source-a'},
      {ref: 'netease:3', source: 'source-c'}
    ])
  })
})
