import {createHash} from 'node:crypto'
import {describe, expect, it} from 'vitest'
import {sha256Hex} from '../src/index/sha256.ts'
import {utf8Decode, utf8Encode, utf8Length} from '../src/index/utf8.ts'

function nodeHash(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex')
}

describe('sha256Hex', () => {
  it('matches published vectors', () => {
    expect(sha256Hex(new Uint8Array(0))).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855')
    expect(sha256Hex(utf8Encode('abc'))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad')
    expect(sha256Hex(utf8Encode('The quick brown fox jumps over the lazy dog'))).toBe(
      'd7a8fbb307d7809469ca9abcb0082e4f8d5651e46d3cdb762d02d0bf37c9e592'
    )
  })

  it('matches node:crypto across block boundaries', () => {
    for (const length of [1, 55, 56, 63, 64, 65, 127, 128, 1000, 100_000]) {
      const bytes = Uint8Array.from({length}, (_, index) => (index * 31 + 7) & 0xff)
      expect(sha256Hex(bytes)).toBe(nodeHash(bytes))
    }
  })

  it('hashes a subarray with a non-zero byte offset', () => {
    const backing = Uint8Array.from({length: 40}, (_, index) => (index * 17 + 3) & 0xff)
    const view = backing.subarray(5, 37)
    expect(sha256Hex(view)).toBe(nodeHash(view))
  })

  it('hashes UTF-8 text', () => {
    for (const text of ['知识库', 'héllo 世界 😀', 'a'.repeat(1000), '']) {
      expect(sha256Hex(utf8Encode(text))).toBe(createHash('sha256').update(text, 'utf8').digest('hex'))
    }
  })
})

describe('utf8', () => {
  it('matches Buffer byte lengths and bytes', () => {
    for (const text of ['', 'ascii', '知识库', 'héllo 世界 😀']) {
      const expected = new Uint8Array(Buffer.from(text, 'utf8'))
      expect(utf8Encode(text)).toEqual(expected)
      expect(utf8Length(text)).toBe(expected.length)
    }
  })

  it('matches Buffer at every encoding threshold', () => {
    for (const text of ['\u007f', '\u0080', '\u07ff', '\u0800', '\uffff', '\u{10000}', '\u{10ffff}']) {
      expect(utf8Encode(text)).toEqual(new Uint8Array(Buffer.from(text, 'utf8')))
      expect(utf8Length(text)).toBe(Buffer.byteLength(text, 'utf8'))
    }
  })

  it('encodes lone surrogates as three bytes', () => {
    expect(Array.from(utf8Encode('\ud800'))).toEqual([0xed, 0xa0, 0x80])
    expect(utf8Length('\ud800')).toBe(3)
  })

  it('decodes UTF-8 and round-trips through the encoder', () => {
    for (const text of ['', 'ascii', '知识库', 'héllo 世界 😀', '\u007f\u0080\u07ff\u0800\uffff\u{10000}\u{10ffff}']) {
      const encoded = new Uint8Array(Buffer.from(text, 'utf8'))
      expect(utf8Decode(encoded)).toBe(text)
      expect(utf8Encode(utf8Decode(encoded))).toEqual(encoded)
    }
  })

  it('round-trips text larger than the decoder flush boundary', () => {
    const text = '知 😀 a'.repeat(30_000)
    const encoded = new Uint8Array(Buffer.from(text, 'utf8'))
    expect(utf8Decode(encoded)).toBe(text)
    expect(utf8Encode(utf8Decode(encoded))).toEqual(encoded)
  })

  it('rejects malformed UTF-8 without returning replacement characters', () => {
    const invalid = [
      [0x80],
      [0xc0, 0x80],
      [0xc1, 0xbf],
      [0xe0, 0x80, 0x80],
      [0xe0, 0x9f, 0xbf],
      [0xed, 0xa0, 0x80],
      [0xf0, 0x8f, 0xbf, 0xbf],
      [0xf4, 0x90, 0x80, 0x80],
      [0xf5, 0x80, 0x80, 0x80],
      [0xff],
      [0xc2],
      [0xe4, 0xb8],
      [0xf0, 0x90, 0x80],
      [0xe4, 0x28, 0x80],
      [0xf0, 0x90, 0x28, 0x80]
    ]
    for (const bytes of invalid) {
      expect(() => utf8Decode(Uint8Array.from(bytes))).toThrowError(/UTF-8|surrogate|out of range/)
    }
    expect(() => utf8Decode(Uint8Array.from([0xed, 0xa0, 0x80]))).toThrowError(
      expect.objectContaining({code: 'invalid_document'})
    )
  })
})
