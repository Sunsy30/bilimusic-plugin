// eslint-disable-next-line sonarjs/redundant-type-aliases -- part of the published contract; engines may narrow it later
export type TokenizerId = string
export type FtsFormat = 'bmfts/1'

export interface Tokenizer {
  readonly id: TokenizerId
  tokenize(text: string, field?: string): string[]
  processTerm?(term: string): string | null
}

export interface IndexDescriptor {
  format: FtsFormat
  schemaVersion: number
  engine: {id: string; version: string}
  configHash: string
  fields: string[]
  storeFields: string[]
  tokenizerId: TokenizerId
  createdAt: number
}

export interface FtsDocument {
  id: string
  [field: string]: unknown
}

export interface FtsStats {
  documents: number
  terms: number
  bytes: number
}

export interface FtsHit {
  docId: string
  score: number
  terms: string[]
}

export interface SearchRequest {
  query: string
  limit?: number
  offset?: number
  operator?: 'OR' | 'AND'
  filter?: Record<string, unknown>
  boost?: Record<string, number>
}

export interface SearchResponse {
  hits: FtsHit[]
  total?: number
  truncated: boolean
}

export interface FtsEngine {
  readonly id: string
  readonly version: string
  open(descriptor: IndexDescriptor, payload: Uint8Array): Promise<void>
  add(documents: FtsDocument[]): Promise<void>
  remove(ids: string[]): Promise<void>
  search(request: SearchRequest): Promise<SearchResponse>
  serialize(): Promise<Uint8Array>
  stats(): Promise<FtsStats>
  close(): Promise<void>
}

export interface IndexEntry {
  key: string
  bytes: number
  updatedAt: number
}

export interface IndexStoreCapabilities {
  readRange?: boolean
  append?: boolean
  mutable?: boolean
}

export interface IndexStore {
  read(key: string): Promise<Uint8Array | null>
  write(key: string, bytes: Uint8Array): Promise<void>
  delete(key: string): Promise<void>
  list(prefix: string): Promise<IndexEntry[]>
  readonly capabilities?: IndexStoreCapabilities
  readRange?(key: string, offset: number, length: number): Promise<Uint8Array>
  append?(key: string, bytes: Uint8Array): Promise<{key: string; bytes: number; hash: string}>
}
