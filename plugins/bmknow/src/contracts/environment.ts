/**
 * Host-runtime compatibility shims.
 *
 * The embedded plugin worker installs a minimal `TextEncoder` with only
 * `encode`. `@msgpack/msgpack` calls `encodeInto` for every string longer
 * than 50 UTF-16 units, and every manifest carries 64-character hashes, so
 * encoding would fail with a raw `TypeError` there. This shim adds the
 * missing method when the host polyfill is in use; native runtimes already
 * provide it and skip the install.
 */

/** Result shape of `TextEncoder.encodeInto`, per the WHATWG Encoding spec. */
interface EncodeIntoResult {
  /** UTF-16 code units consumed from the source. */
  read: number
  /** Bytes written into the destination. */
  written: number
}

/** UTF-8 byte width of a scalar value. */
function scalarWidth(code: number): number {
  if (code < 0x80) return 1
  if (code < 0x800) return 2
  if (code < 0x10000) return 3
  return 4
}

/** Writes one UTF-8 scalar; the caller already checked capacity. */
function writeScalar(destination: Uint8Array, offset: number, code: number, width: number): void {
  if (width === 1) destination[offset] = code
  else if (width === 2) {
    destination[offset] = 0xc0 | (code >> 6)
    destination[offset + 1] = 0x80 | (code & 0x3f)
  } else if (width === 3) {
    destination[offset] = 0xe0 | (code >> 12)
    destination[offset + 1] = 0x80 | ((code >> 6) & 0x3f)
    destination[offset + 2] = 0x80 | (code & 0x3f)
  } else {
    destination[offset] = 0xf0 | (code >> 18)
    destination[offset + 1] = 0x80 | ((code >> 12) & 0x3f)
    destination[offset + 2] = 0x80 | ((code >> 6) & 0x3f)
    destination[offset + 3] = 0x80 | (code & 0x3f)
  }
}

/**
 * Reads one scalar starting at `index`. Lone surrogates become U+FFFD, which
 * matches `TextEncoder.encode` and the host polyfill.
 */
function readScalar(text: string, index: number): {code: number; units: number} {
  const first = text.charCodeAt(index)
  if (first >= 0xd800 && first <= 0xdbff) {
    const second = text.charCodeAt(index + 1)
    if (second >= 0xdc00 && second <= 0xdfff) {
      return {code: 0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00), units: 2}
    }
    return {code: 0xfffd, units: 1}
  }
  if (first >= 0xdc00 && first <= 0xdfff) return {code: 0xfffd, units: 1}
  return {code: first, units: 1}
}

function encodeInto(source: string, destination: Uint8Array): EncodeIntoResult {
  if (!(destination instanceof Uint8Array)) {
    throw new TypeError('encodeInto: destination must be a Uint8Array')
  }
  const text = String(source)
  let read = 0
  let written = 0
  while (read < text.length) {
    const scalar = readScalar(text, read)
    const width = scalarWidth(scalar.code)
    if (written + width > destination.length) break
    writeScalar(destination, written, scalar.code, width)
    read += scalar.units
    written += width
  }
  return {read, written}
}

/**
 * Installs `TextEncoder.prototype.encodeInto` when the runtime lacks it.
 * Idempotent; safe to call before any MessagePack or Protobuf encoding.
 */
export function installTextEncoderEncodeInto(): void {
  if (typeof TextEncoder === 'undefined' || typeof TextEncoder.prototype.encodeInto === 'function') return
  try {
    Object.defineProperty(TextEncoder.prototype, 'encodeInto', {
      configurable: true,
      enumerable: true,
      writable: true,
      value: encodeInto
    })
  } catch {
    // A frozen prototype cannot be patched. Decoding stays available; only a
    // manifest encode that needs the long-string path would fail afterwards.
  }
}
