import {afterEach, describe, expect, it, vi} from 'vitest'
import {installTextEncoderEncodeInto} from '../src/contracts/environment.ts'
import {encodeBmknowPayload as encodeWithNativeEncoder} from '../src/contracts/payload.ts'
import {validPayload} from './contract-fixtures.ts'

/** Captured before any test replaces the global. */
const NativeTextEncoder = TextEncoder

/**
 * Copy of the host's `plugin_runtime/platform.js` TextEncoder: it implements
 * `encode` only, which is exactly why msgpack's long-string path fails there.
 */
class HostTextEncoder {
  get encoding(): string {
    return 'utf-8'
  }

  encode(input = ''): Uint8Array {
    const bytes: number[] = []
    for (const character of String(input)) {
      let value = character.codePointAt(0) as number
      if (value >= 0xd800 && value <= 0xdfff) value = 0xfffd
      if (value < 0x80) bytes.push(value)
      else if (value < 0x800) bytes.push(0xc0 | (value >> 6), 0x80 | (value & 0x3f))
      else if (value < 0x10000) {
        bytes.push(0xe0 | (value >> 12), 0x80 | ((value >> 6) & 0x3f), 0x80 | (value & 0x3f))
      } else {
        bytes.push(
          0xf0 | (value >> 18),
          0x80 | ((value >> 12) & 0x3f),
          0x80 | ((value >> 6) & 0x3f),
          0x80 | (value & 0x3f)
        )
      }
    }
    return Uint8Array.from(bytes)
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('host TextEncoder compatibility', () => {
  it('encodes a manifest through the host polyfill', async () => {
    const expected = encodeWithNativeEncoder(validPayload())
    vi.stubGlobal('TextEncoder', HostTextEncoder)
    vi.resetModules()
    expect('encodeInto' in HostTextEncoder.prototype).toBe(false)
    const {encodeBmknowPayload} = await import('../src/contracts/payload.ts')
    // The fresh msgpack module built its shared encoder from the host class;
    // loading the codec installed `encodeInto` on that class first.
    expect('encodeInto' in HostTextEncoder.prototype).toBe(true)
    // Every hash is 64 characters, so msgpack takes its `encodeInto` path.
    expect(encodeBmknowPayload(validPayload())).toEqual(expected)
  })

  it('writes whole scalars and reports the consumed input', () => {
    vi.stubGlobal('TextEncoder', HostTextEncoder)
    installTextEncoderEncodeInto()
    const encoder = new TextEncoder()
    const destination = new Uint8Array(4)
    expect(encoder.encodeInto('a中b', destination)).toEqual({read: 2, written: 4})
    expect(destination).toEqual(new NativeTextEncoder().encode('a中'))
    expect(encoder.encodeInto('a中b', destination.subarray(4))).toEqual({read: 0, written: 0})
  })

  it('never splits a surrogate pair and replaces lone surrogates', () => {
    vi.stubGlobal('TextEncoder', HostTextEncoder)
    installTextEncoderEncodeInto()
    const encoder = new TextEncoder()
    expect(encoder.encodeInto('😀', new Uint8Array(3))).toEqual({read: 0, written: 0})
    const pair = new Uint8Array(4)
    expect(encoder.encodeInto('😀!', pair)).toEqual({read: 2, written: 4})
    expect(pair).toEqual(new NativeTextEncoder().encode('😀'))
    const lone = new Uint8Array(8)
    const result = encoder.encodeInto('\ud800', lone)
    expect(result).toEqual({read: 1, written: 3})
    expect(lone.subarray(0, 3)).toEqual(new NativeTextEncoder().encode('�'))
  })
})
