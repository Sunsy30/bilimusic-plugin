import {describe, expect, it} from 'vitest'
import {compareIds} from './sort.js'

describe('compareIds', () => {
  it('uses Unicode code point order instead of UTF-16 code unit order', () => {
    expect(['\u{1F600}', '\uFF00', '\uE000'].sort(compareIds)).toEqual(['\uE000', '\uFF00', '\u{1F600}'])
    expect(compareIds('\uE000', '\uFF00')).toBeLessThan(0)
    expect(compareIds('\uFF00', '\u{1F600}')).toBeLessThan(0)
    // Default UTF-16 comparison would put the surrogate pair for U+1F600 before U+E000.
  })

  it('compares unpaired surrogates by their own code unit value', () => {
    expect(compareIds('\uD800', '\u{10000}')).toBeLessThan(0)
    expect(compareIds('\uDFFF', '\uE000')).toBeLessThan(0)
    expect(compareIds('\uE000', '\u{1F600}')).toBeLessThan(0)
    expect(compareIds('\uD800', '\uD800')).toBe(0)
  })

  it('orders prefixes and equal ids consistently', () => {
    expect(compareIds('a', 'ab')).toBeLessThan(0)
    expect(compareIds('ab', 'a')).toBeGreaterThan(0)
    expect(compareIds('music', 'music')).toBe(0)
    expect(compareIds('乐', '音')).toBeLessThan(0)
  })
})
