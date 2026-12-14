import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'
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

beforeEach(() => {
  // Tests in this file install the shim on the shared class; start clean so
  // each case observes the exact polyfill the host provides.
  Reflect.deleteProperty(HostTextEncoder.prototype, 'encodeInto')
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('host TextEncoder compatibility', () => {
  it('installs the shim when the codec module loads', async () => {
    const expected = encodeWithNativeEncoder(validPayload())
    vi.stubGlobal('TextEncoder', HostTextEncoder)
    vi.resetModules()
    expect('encodeInto' in HostTextEncoder.prototype).toBe(false)
    const {encodeBmknowPayload} = await import('../src/contracts/payload.ts')
    // The codec's module body patches the global class before any encode.
    expect('encodeInto' in HostTextEncoder.prototype).toBe(true)
    // Vitest may reuse a cached msgpack module here; the direct cases below
    // prove the call semantics, including msgpack's subarray destination.
    expect(encodeBmknowPayload(validPayload())).toEqual(expected)
  })

  it('writes into a view at a non-zero offset like msgpack', () => {
    vi.stubGlobal('TextEncoder', HostTextEncoder)
    installTextEncoderEncodeInto()
    const encoder = new TextEncoder()
    const expected = new NativeTextEncoder().encode('a😀中z')
    const buffer = new Uint8Array(expected.length + 5)
    const view = buffer.subarray(3)
    expect(encoder.encodeInto('a😀中z', view)).toEqual({read: 5, written: expected.length})
    expect(view.subarray(0, expected.length)).toEqual(expected)
    expect(view.subarray(expected.length)).toEqual(new Uint8Array(2))
    expect(buffer.subarray(0, 3)).toEqual(new Uint8Array(3))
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
