import {create, fromBinary, toBinary} from '@bufbuild/protobuf'
import type {FtsStats, IndexDescriptor} from '@sunsy30-repo/bmfts'
import {EngineSchema, IndexEnvelopeSchema, StatsSchema, type IndexEnvelope} from '@sunsy30-repo/bmfts/envelope'
import {ENGINE_FORMAT, ENGINE_SCHEMA_VERSION} from './descriptor.ts'
import {bmknowError} from './errors.ts'
import {decodeBmknowPayload, encodeBmknowPayload, parseBmknowPayload} from './payload.ts'
import {BMKNOW_FORMAT, BMKNOW_SCHEMA_VERSION, MAX_INDEX_BYTES, type BmknowPayload} from './types.ts'

/** Header shared by every index envelope. */
export interface EnvelopeHeader {
  /** Registered format id. */
  format: string
  /** Payload schema version for that format. */
  schemaVersion: number
  /** Engine that produced the referenced index. */
  engine: {id: string; version: string}
  /** Engine configuration fingerprint. */
  configHash: string
  /** Tokenizer recorded by the engine. */
  tokenizerId: string
  /** Statistics of the referenced engine index. */
  stats: FtsStats
}

/** Header of a bmknow manifest, decoded without decoding its payload. */
export interface BmknowEnvelopeHeader extends EnvelopeHeader {
  format: typeof BMKNOW_FORMAT
  schemaVersion: typeof BMKNOW_SCHEMA_VERSION
}

function headerFromMessage(message: IndexEnvelope): EnvelopeHeader {
  const engine = message.engine
  const stats = message.stats
  if (engine === undefined || stats === undefined) {
    throw bmknowError('parse_error', 'envelope: missing engine or stats')
  }
  return {
    format: message.format,
    schemaVersion: message.schemaVersion,
    engine: {id: engine.id, version: engine.version},
    configHash: message.configHash,
    tokenizerId: message.tokenizerId,
    stats: {
      documents: parsedStat(stats.documents, 'stats.documents'),
      terms: parsedStat(stats.terms, 'stats.terms'),
      bytes: parsedStat(stats.bytes, 'stats.bytes')
    }
  }
}

function parsedStat(value: bigint, field: string): number {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 0) {
    throw bmknowError('parse_error', `${field}: must be a non-negative safe integer`)
  }
  return number
}

function expectStat(value: number, field: string, min: number): number {
  if (!Number.isSafeInteger(value) || value < min) {
    throw bmknowError('invalid_config', `${field}: must be a safe integer`)
  }
  return value
}

function assertHeaderMatchesDescriptor(header: EnvelopeHeader, descriptor: IndexDescriptor): void {
  if (
    header.engine.id !== descriptor.engine.id ||
    header.engine.version !== descriptor.engine.version ||
    header.configHash !== descriptor.configHash ||
    header.tokenizerId !== descriptor.tokenizerId
  ) {
    throw bmknowError('config_mismatch', 'envelope: header does not match the manifest descriptor')
  }
}

function parseEnvelopeMessage(bytes: Uint8Array): IndexEnvelope {
  if (bytes.byteLength > MAX_INDEX_BYTES) {
    throw bmknowError('index_too_large', `envelope: exceeds ${String(MAX_INDEX_BYTES)} bytes`)
  }
  let message: IndexEnvelope
  try {
    message = fromBinary(IndexEnvelopeSchema, bytes)
  } catch {
    throw bmknowError('parse_error', 'envelope: not valid Protobuf')
  }
  if (message.format !== BMKNOW_FORMAT) {
    throw bmknowError('unsupported_format', 'envelope.format: unsupported format')
  }
  if (message.schemaVersion !== BMKNOW_SCHEMA_VERSION) {
    throw bmknowError('unsupported_format', 'envelope.schemaVersion: unsupported schema version')
  }
  if (message.payload.byteLength === 0) throw bmknowError('parse_error', 'envelope.payload: is empty')
  return message
}

/**
 * Encodes a `bmknow/1` envelope. `stats` must describe the referenced engine
 * envelope; `stats.bytes` has to equal `payload.engineIndex.bytes`, otherwise
 * the manifest would point at an index whose header cannot be validated.
 *
 * @param payload - Manifest payload; it is normalized before encoding.
 * @param stats - Statistics copied from the engine envelope.
 * @returns The encoded Protobuf envelope, at most {@link MAX_INDEX_BYTES}.
 */
export function encodeBmknowEnvelope(payload: BmknowPayload, stats: FtsStats): Uint8Array {
  const normalized = parseBmknowPayload(payload)
  if (normalized.engineIndex.bytes !== expectStat(stats.bytes, 'stats.bytes', 1)) {
    throw bmknowError('config_mismatch', 'stats.bytes: does not match payload.engineIndex.bytes')
  }
  const descriptor = normalized.descriptor
  const message = create(IndexEnvelopeSchema, {
    format: BMKNOW_FORMAT,
    schemaVersion: BMKNOW_SCHEMA_VERSION,
    engine: create(EngineSchema, {id: descriptor.engine.id, version: descriptor.engine.version}),
    configHash: descriptor.configHash,
    tokenizerId: descriptor.tokenizerId,
    stats: create(StatsSchema, {
      documents: BigInt(expectStat(stats.documents, 'stats.documents', 0)),
      terms: BigInt(expectStat(stats.terms, 'stats.terms', 0)),
      bytes: BigInt(stats.bytes)
    }),
    payload: encodeBmknowPayload(normalized)
  })
  const encoded = toBinary(IndexEnvelopeSchema, message)
  if (encoded.byteLength > MAX_INDEX_BYTES) {
    throw bmknowError('index_too_large', `envelope: exceeds ${String(MAX_INDEX_BYTES)} bytes`)
  }
  return encoded
}

/**
 * Decodes the header of a `bmknow/1` envelope without decoding its payload.
 *
 * @param bytes - Protobuf envelope bytes.
 * @returns The validated header.
 */
export function readBmknowEnvelopeHeader(bytes: Uint8Array): BmknowEnvelopeHeader {
  const header = headerFromMessage(parseEnvelopeMessage(bytes))
  return {
    format: BMKNOW_FORMAT,
    schemaVersion: BMKNOW_SCHEMA_VERSION,
    engine: header.engine,
    configHash: header.configHash,
    tokenizerId: header.tokenizerId,
    stats: header.stats
  }
}

/**
 * Decodes a `bmknow/1` envelope and validates its payload plus the header /
 * descriptor agreement.
 *
 * @param bytes - Protobuf envelope bytes.
 * @returns The normalized payload.
 */
export function decodeBmknowEnvelope(bytes: Uint8Array): BmknowPayload {
  const message = parseEnvelopeMessage(bytes)
  const header = headerFromMessage(message)
  const payload = decodeBmknowPayload(message.payload)
  assertHeaderMatchesDescriptor(header, payload.descriptor)
  if (header.stats.bytes !== payload.engineIndex.bytes) {
    throw bmknowError('parse_error', 'envelope.stats.bytes: does not match payload.engineIndex.bytes')
  }
  return payload
}

/**
 * Checks a manifest header against the header of the engine envelope it
 * references. Both must describe the same index before chunks may be mapped
 * back to text.
 *
 * @param manifest - Header read from the bmknow envelope.
 * @param engine - Header read from the referenced `bmfts/1` envelope.
 */
export function assertBmknowHeaderMatchesEngine(manifest: BmknowEnvelopeHeader, engine: EnvelopeHeader): void {
  if (engine.format !== ENGINE_FORMAT || engine.schemaVersion !== ENGINE_SCHEMA_VERSION) {
    throw bmknowError('unsupported_format', 'engine envelope: unsupported format')
  }
  if (
    manifest.engine.id !== engine.engine.id ||
    manifest.engine.version !== engine.engine.version ||
    manifest.configHash !== engine.configHash ||
    manifest.tokenizerId !== engine.tokenizerId
  ) {
    throw bmknowError('config_mismatch', 'manifest header does not match the engine envelope')
  }
  if (
    manifest.stats.documents !== engine.stats.documents ||
    manifest.stats.terms !== engine.stats.terms ||
    manifest.stats.bytes !== engine.stats.bytes
  ) {
    throw bmknowError('parse_error', 'manifest stats do not match the engine envelope')
  }
}
