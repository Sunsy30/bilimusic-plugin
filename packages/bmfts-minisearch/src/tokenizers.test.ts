import type {Tokenizer} from '@sunsy30-repo/bmfts'
import {describe, expect, it} from 'vitest'
import {
  cjkBigramV1,
  CJK_BIGRAM_V1_ID,
  LOWERCASE_V1_ID,
  lowercaseV1,
  resolveTokenizer,
  unicodeV1,
  UNICODE_V1_ID
} from './tokenizers.js'

function terms(tokenizer: Tokenizer, text: string): string[] {
  const normalized: string[] = []
  for (const term of tokenizer.tokenize(text)) {
    const processed = tokenizer.processTerm === undefined ? term : tokenizer.processTerm(term)
    if (processed !== null) normalized.push(processed)
  }
  return normalized
}

describe('cjk-bigram-v1', () => {
  it('splits a Han run into adjacent bigrams', () => {
    expect(terms(cjkBigramV1, '我喜欢听音乐和播客')).toEqual([
      '我喜',
      '喜欢',
      '欢听',
      '听音',
      '音乐',
      '乐和',
      '和播',
      '播客'
    ])
  })

  it('keeps Latin words and digits whole and lowercases them', () => {
    expect(terms(cjkBigramV1, 'Listen to 音乐，podcast 2024')).toEqual(['listen', 'to', '音乐', 'podcast', '2024'])
  })

  it('does not index single-character Han runs', () => {
    expect(terms(cjkBigramV1, '音')).toEqual([])
    expect(terms(cjkBigramV1, '听 音乐')).toEqual(['音乐'])
  })

  it('does not build bigrams across punctuation boundaries', () => {
    expect(terms(cjkBigramV1, '音乐，播放')).toEqual(['音乐', '播放'])
  })

  it('applies NFKC normalization before splitting', () => {
    expect(terms(cjkBigramV1, 'Ｌｉｓｔｅｎ ①')).toEqual(['listen', '1'])
  })

  it('treats Extension B and later Han characters as bigrams too', () => {
    expect(terms(cjkBigramV1, '𠮷野家')).toEqual(['𠮷野', '野家'])
  })

  it('treats emoji, symbols and unknown characters as separators', () => {
    expect(terms(cjkBigramV1, '🎵音乐🎶♬ 𝄞')).toEqual(['音乐'])
    expect(() => terms(cjkBigramV1, 'a\uD800b')).not.toThrow()
  })
})

describe('unicode-v1', () => {
  it('splits on Unicode word boundaries and keeps Han runs whole', () => {
    expect(terms(unicodeV1, 'Music, 音乐 and 2024')).toEqual(['music', '音乐', 'and', '2024'])
  })

  it('splits hyphenated and accented words on non-word characters', () => {
    expect(terms(unicodeV1, 'state-of-the-art café')).toEqual(['state', 'of', 'the', 'art', 'café'])
  })

  it('treats emoji as separators and normalizes full-width forms', () => {
    expect(terms(unicodeV1, '🎶 Ｍｕｓｉｃ 🎶')).toEqual(['music'])
  })
})

describe('lowercase-v1', () => {
  it('lowercases terms', () => {
    expect(lowercaseV1('MuSiC')).toBe('music')
  })
})

describe('resolveTokenizer', () => {
  it('resolves the built-in ids', () => {
    expect(resolveTokenizer(CJK_BIGRAM_V1_ID)).toBe(cjkBigramV1)
    expect(resolveTokenizer(UNICODE_V1_ID)).toBe(unicodeV1)
    expect(resolveTokenizer(LOWERCASE_V1_ID)).toBeUndefined()
    expect(resolveTokenizer('missing-v1')).toBeUndefined()
  })

  it('exposes frozen tokenizer objects', () => {
    expect(Object.isFrozen(cjkBigramV1)).toBe(true)
    expect(Object.isFrozen(unicodeV1)).toBe(true)
  })
})
