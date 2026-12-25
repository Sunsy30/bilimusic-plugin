import {createIndex, type BmftsIndex, type CreateIndexOptions} from '@sunsy30-repo/bmfts-minisearch'
import {ENGINE_CONFIG} from '../contracts/descriptor.ts'

/**
 * Explicit payload options for bmknow indexes. Frozen snapshots are the
 * service-period format; pinning the codec here keeps new generations on the
 * FTS-17a/17b snapshot path even if the package default changes again.
 */
export const ENGINE_CREATE_OPTIONS: CreateIndexOptions = Object.freeze({payloadCodec: 'frozen-deflate'})

/**
 * Creates an index for a bmknow build or service period. Build-period calls
 * add documents and call `serialize()` to freeze a snapshot; service-period
 * calls `open()` the persisted snapshot and are read-only afterwards.
 *
 * @returns An empty index configured for bmknow's fields and tokenizer.
 */
export function createBmknowEngine(): BmftsIndex {
  return createIndex(ENGINE_CONFIG, ENGINE_CREATE_OPTIONS)
}
