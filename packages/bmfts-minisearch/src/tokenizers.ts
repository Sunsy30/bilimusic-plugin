import type {Tokenizer, TokenizerId} from '@sunsy30-repo/bmfts'

/** Stable id of the default CJK bigram tokenizer. */
export const CJK_BIGRAM_V1_ID = 'cjk-bigram-v1'

/** Stable id of the generic Unicode word-boundary tokenizer. */
export const UNICODE_V1_ID = 'unicode-v1'

/** Stable id of the default term normalization step. */
export const LOWERCASE_V1_ID = 'lowercase-v1'

// Explicit ranges instead of `\p{Script=Han}` so that the module keeps working
// in embedded runtimes with partial Unicode property support.
const HAN_RANGES: readonly (readonly [number, number])[] = [
  [0x3400, 0x4dbf], // CJK Unified Ideographs Extension A
  [0x4e00, 0x9fff], // CJK Unified Ideographs
  [0xf900, 0xfaff], // CJK Compatibility Ideographs
  [0x20000, 0x2a6df], // Extension B
  [0x2a700, 0x2b73f], // Extension C
  [0x2b740, 0x2b81f], // Extension D
  [0x2b820, 0x2ceaf], // Extension E
  [0x2ceb0, 0x2ebef], // Extension F
  [0x2ebf0, 0x2ee5f], // Extension I
  [0x30000, 0x3134f], // Extension G
  [0x31350, 0x323af], // Extension H
  [0x2f800, 0x2fa1f] // Compatibility Ideographs Supplement
]

function isHan(codePoint: number): boolean {
  for (const [start, end] of HAN_RANGES) {
    if (codePoint >= start && codePoint <= end) return true
  }
  // Ideographic iteration mark and ideographic zero.
  return codePoint === 0x3005 || codePoint === 0x3007
}

const WORD_CHARACTER = /[\p{L}\p{N}]/u

function isWordCharacter(character: string): boolean {
  return WORD_CHARACTER.test(character)
}

/**
 * Default term normalization: lowercases the term with the Unicode default
 * case mapping of `String.prototype.toLowerCase`.
 *
 * @param term - Term produced by a tokenizer.
 * @returns The lowercased term.
 */
export function lowercaseV1(term: string): string {
  return term.toLowerCase()
}

function bigrams(run: string): string[] {
  const characters = [...run]
  // Unigrams are not indexed: queries with a single character fall back to an
  // original-text scan at a higher layer, so they must not create main terms.
  if (characters.length < 2) return []
  const tokens: string[] = []
  for (let index = 0; index + 1 < characters.length; index += 1) {
    tokens.push(`${characters[index]}${characters[index + 1]}`)
  }
  return tokens
}

/**
 * Splits text into Han bigrams and whole Latin/digit words after NFKC
 * normalization. Han runs of one character produce no token; runs with two or
 * more characters produce every adjacent pair. Punctuation, emoji and other
 * symbols are separators and never throw.
 *
 * @param text - Text to split.
 * @returns Terms in document order.
 */
function cjkBigramTokenize(text: string): string[] {
  const normalized = text.normalize('NFKC')
  const tokens: string[] = []
  let word = ''
  let han = ''
  const flushWord = (): void => {
    if (word.length > 0) tokens.push(word)
    word = ''
  }
  const flushHan = (): void => {
    tokens.push(...bigrams(han))
    han = ''
  }
  for (const character of normalized) {
    const codePoint = character.codePointAt(0) ?? 0
    if (isHan(codePoint)) {
      flushWord()
      han += character
    } else if (isWordCharacter(character)) {
      flushHan()
      word += character
    } else {
      flushWord()
      flushHan()
    }
  }
  flushWord()
  flushHan()
  return tokens
}

/**
 * Splits text on Unicode word boundaries after NFKC normalization, keeping
 * every run of letters and digits as one term. It is a generic fallback, not
 * the default for Chinese: a Han run without punctuation becomes one term.
 *
 * @param text - Text to split.
 * @returns Terms in document order.
 */
function unicodeTokenize(text: string): string[] {
  const normalized = text.normalize('NFKC')
  const tokens: string[] = []
  let word = ''
  for (const character of normalized) {
    if (isWordCharacter(character)) {
      word += character
    } else if (word.length > 0) {
      tokens.push(word)
      word = ''
    }
  }
  if (word.length > 0) tokens.push(word)
  return tokens
}

/**
 * Default tokenizer for Chinese: Han bigrams plus whole Latin/digit words,
 * with NFKC normalization and lowercased terms.
 */
export const cjkBigramV1: Tokenizer = Object.freeze({
  id: CJK_BIGRAM_V1_ID,
  tokenize: cjkBigramTokenize,
  processTerm: lowercaseV1
})

/**
 * Generic Unicode word-boundary tokenizer with NFKC normalization and
 * lowercased terms. Suitable for space-delimited languages; not the default
 * for Chinese text.
 */
export const unicodeV1: Tokenizer = Object.freeze({
  id: UNICODE_V1_ID,
  tokenize: unicodeTokenize,
  processTerm: lowercaseV1
})

const builtinTokenizers: Readonly<Record<TokenizerId, Tokenizer>> = Object.freeze({
  [CJK_BIGRAM_V1_ID]: cjkBigramV1,
  [UNICODE_V1_ID]: unicodeV1
})

/**
 * Looks up a built-in tokenizer by the id recorded in
 * `FtsConfig.tokenizerId`.
 *
 * @param id - Tokenizer id to resolve.
 * @returns The built-in tokenizer, or `undefined` when the id is not built in.
 */
export function resolveTokenizer(id: TokenizerId): Tokenizer | undefined {
  return builtinTokenizers[id]
}
