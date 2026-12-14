import type {BmknowPayload, ChunkRef} from '../contracts/types.ts'
import {utf8Decode} from './utf8.ts'

/** Blob reference of one stored chunk, derived from the manifest. */
export function chunkBlobRef(payload: BmknowPayload, chunk: ChunkRef): {key: string; bytes: number; hash: string} {
  return {
    key: `${payload.docStore.prefix}/${chunk.hash}.bin`,
    bytes: chunk.byteEnd - chunk.byteStart,
    hash: chunk.hash
  }
}

/** Reads and decodes one stored chunk through a text store. */
export async function readChunkText(
  store: {read(ref: {key: string; bytes: number; hash: string}): Promise<Uint8Array>},
  payload: BmknowPayload,
  chunk: ChunkRef
): Promise<string> {
  return utf8Decode(await store.read(chunkBlobRef(payload, chunk)))
}
