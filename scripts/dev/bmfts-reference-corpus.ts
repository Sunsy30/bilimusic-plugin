#!/usr/bin/env node
// Generates the deterministic FTS-15 reference corpus (`bmfts-reference-tracks-3k`
// v1) used by the FTS-17b size, open and rebuild gates. The committed fixtures
// must equal this generator byte for byte; bmfts-reference-corpus.test.ts
// regenerates them and compares hashes.
//
// Run `pnpm corpus:generate` after an intentional generator change, then review
// the manifest diff (count, seed, sha256, bytes) in the same PR.
import {createHash} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import process from 'node:process'
import {fileURLToPath, pathToFileURL} from 'node:url'

/** Bump when a generator change intentionally alters the fixture bytes. */
export const REFERENCE_CORPUS_GENERATOR_VERSION = 1

/** Fixed seed from the FTS-15 reference fixture (`bmfts-reference-tracks-3k` v1). */
export const REFERENCE_CORPUS_SEED = 20_261_219

/** Number of tracks in each variant. */
export const REFERENCE_CORPUS_SIZE = 3000

/** Tokenizer used by the reference gates. */
export const REFERENCE_CORPUS_TOKENIZER_ID = 'cjk-bigram-v1'

/** Store fields of the bmknow reference variant (the `[]` variant is the lower bound). */
export const REFERENCE_CORPUS_BMKNOW_STORE_FIELDS = ['chunkId', 'docId', 'title', 'lineStart'] as const

/**
 * Variants of the reference corpus. `no-lyrics` carries the three metadata
 * fields; `with-lyrics` adds the synthetic lyric body.
 */
export const REFERENCE_CORPUS_VARIANTS = {
  'no-lyrics': {
    fields: ['title', 'artist', 'album'],
    body: false
  },
  'with-lyrics': {
    fields: ['title', 'artist', 'album', 'body'],
    body: true
  }
} as const

/** Variant key of the reference corpus. */
export type ReferenceVariant = keyof typeof REFERENCE_CORPUS_VARIANTS

const REFERENCE_DIRECTORY = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../packages/bmfts-minisearch/fixtures/reference-tracks-3k'
)

const ZH_WORDS = [
  '音乐',
  '城市',
  '夜色',
  '灯光',
  '旋律',
  '微风',
  '街道',
  '星河',
  '清晨',
  '节奏',
  '吉他',
  '钢琴',
  '夏夜',
  '雨季',
  '回忆',
  '远方',
  '海边',
  '天空',
  '心跳',
  '温柔',
  '旅行',
  '列车',
  '烟火',
  '月光',
  '歌声',
  '故事',
  '时光',
  '梦境',
  '晚风',
  '窗台'
]

const EN_WORDS = [
  'music',
  'city',
  'night',
  'light',
  'melody',
  'breeze',
  'street',
  'star',
  'morning',
  'rhythm',
  'guitar',
  'piano',
  'summer',
  'rain',
  'memory',
  'horizon',
  'ocean',
  'sky',
  'heart',
  'gentle',
  'travel',
  'train',
  'firework',
  'moon',
  'song',
  'story',
  'time',
  'dream',
  'wind',
  'window'
]

const JA_WORDS = ['アルバム', 'メロディー', 'ライブ', 'ツアー', 'シングル', 'ステージ', 'ハーモニー', 'リズム']

const GENRES = ['流行', '摇滚', '民谣', '电子', '爵士', '古典', '说唱', '独立', '影视原声']

const SEPARATORS = [' ', ' ', ' ', ' ', '']

/** Document shape stored in the reference JSONL fixtures. */
export interface ReferenceDocument {
  id: string
  title: string
  artist: string
  album: string
  body: string
  chunkId: string
  docId: string
  lineStart: number
}

/** Per-variant metadata stored in the reference manifest. */
export interface ReferenceVariantManifest {
  file: string
  bytes: number
  sha256: string
  documents: number
  fieldCharacters: Record<string, number>
  meanCharactersPerDocument: number
  bodyLinesMin: number
  bodyLinesMax: number
  bodyLengthMin: number
  bodyLengthMax: number
}

/** Sidecar metadata that pins the reference fixtures to this generator. */
export interface ReferenceCorpusManifest {
  schema: 1
  generator: string
  generatorVersion: number
  spec: {
    name: 'bmfts-reference-tracks-3k'
    version: 1
    seed: number
    count: number
    tokenizerId: string
    storeFields: string[]
    variants: typeof REFERENCE_CORPUS_VARIANTS
  }
  variants: Record<ReferenceVariant, ReferenceVariantManifest>
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 0x1_0000_0000
  }
}

function pick<T>(random: () => number, values: readonly T[]): T {
  return values[Math.floor(random() * values.length)] as T
}

function makeTitle(random: () => number): string {
  const parts: string[] = []
  const count = 3 + Math.floor(random() * 4)
  for (let index = 0; index < count; index += 1) {
    const roll = random()
    if (roll < 0.45) parts.push(pick(random, ZH_WORDS))
    else if (roll < 0.8) parts.push(pick(random, EN_WORDS))
    else parts.push(pick(random, JA_WORDS))
  }
  return parts.join(pick(random, SEPARATORS))
}

function makeArtist(random: () => number): string {
  const parts: string[] = []
  const count = 1 + Math.floor(random() * 3)
  for (let index = 0; index < count; index += 1) {
    const roll = random()
    parts.push(roll < 0.6 ? pick(random, ZH_WORDS) : pick(random, EN_WORDS))
  }
  return parts.join(random() < 0.5 ? ' ' : '')
}

function makeAlbum(random: () => number): string {
  const parts: string[] = [pick(random, GENRES)]
  const count = 1 + Math.floor(random() * 3)
  for (let index = 0; index < count; index += 1) {
    parts.push(random() < 0.55 ? pick(random, ZH_WORDS) : pick(random, EN_WORDS))
  }
  return parts.join(random() < 0.5 ? ' ' : '')
}

function makeLyrics(random: () => number): string {
  const lines: string[] = []
  const lineCount = 10 + Math.floor(random() * 14)
  for (let line = 0; line < lineCount; line += 1) {
    const tokens: string[] = []
    const tokenCount = 6 + Math.floor(random() * 8)
    for (let index = 0; index < tokenCount; index += 1) {
      const roll = random()
      if (roll < 0.55) tokens.push(pick(random, ZH_WORDS))
      else if (roll < 0.88) tokens.push(pick(random, EN_WORDS))
      else tokens.push(pick(random, JA_WORDS))
    }
    lines.push(tokens.join(random() < 0.75 ? ' ' : ', '))
  }
  return lines.join('\n')
}

/**
 * Generates the reference documents in ids `track-0001`..`track-3000` order.
 * The generation order is fixed by the mulberry32 seed.
 *
 * @returns 3,000 documents.
 */
export function generateReferenceDocuments(): ReferenceDocument[] {
  const random = mulberry32(REFERENCE_CORPUS_SEED)
  const documents: ReferenceDocument[] = []
  for (let index = 0; index < REFERENCE_CORPUS_SIZE; index += 1) {
    const id = `track-${String(index + 1).padStart(4, '0')}`
    const title = makeTitle(random)
    const artist = makeArtist(random)
    const album = makeAlbum(random)
    const body = makeLyrics(random)
    documents.push({
      id,
      title,
      artist,
      album,
      body,
      chunkId: `${id}:0`,
      docId: id,
      lineStart: 1
    })
  }
  return documents
}

/**
 * Serializes one variant as JSON Lines with a trailing newline. Field order
 * matches the FTS-15 reference fixture so the committed hashes are stable.
 *
 * @param documents - Reference documents.
 * @param variant - Variant key.
 * @returns Fixture text.
 */
export function serializeReferenceVariant(documents: readonly ReferenceDocument[], variant: ReferenceVariant): string {
  const hasBody = REFERENCE_CORPUS_VARIANTS[variant].body
  const lines = documents.map(document => {
    const record: Record<string, unknown> = {
      id: document.id,
      title: document.title,
      artist: document.artist,
      album: document.album
    }
    if (hasBody) record.body = document.body
    record.chunkId = document.chunkId
    record.docId = document.docId
    record.lineStart = document.lineStart
    return JSON.stringify(record)
  })
  return `${lines.join('\n')}\n`
}

function variantManifest(
  documents: readonly ReferenceDocument[],
  variant: ReferenceVariant,
  text: string
): ReferenceVariantManifest {
  const spec = REFERENCE_CORPUS_VARIANTS[variant]
  const fieldCharacters: Record<string, number> = {}
  for (const field of spec.fields) {
    fieldCharacters[field] = documents.reduce((sum, document) => sum + document[field].length, 0)
  }
  fieldCharacters.total = Object.values(fieldCharacters).reduce((sum, value) => sum + value, 0)
  const hasBody = spec.body
  return {
    file: `documents.${variant}.jsonl`,
    bytes: Buffer.byteLength(text, 'utf8'),
    sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
    documents: documents.length,
    fieldCharacters,
    meanCharactersPerDocument: Number((fieldCharacters.total / documents.length).toFixed(2)),
    bodyLinesMin: hasBody ? Math.min(...documents.map(document => document.body.split('\n').length)) : 0,
    bodyLinesMax: hasBody ? Math.max(...documents.map(document => document.body.split('\n').length)) : 0,
    bodyLengthMin: hasBody ? Math.min(...documents.map(document => document.body.length)) : 0,
    bodyLengthMax: hasBody ? Math.max(...documents.map(document => document.body.length)) : 0
  }
}

/**
 * Builds the reference manifest from generated variant texts.
 *
 * @param texts - Serialized fixture text keyed by variant.
 * @returns Manifest with hashes, bytes and character statistics.
 */
export function buildReferenceManifest(texts: Record<ReferenceVariant, string>): ReferenceCorpusManifest {
  const documents = generateReferenceDocuments()
  return {
    schema: 1,
    generator: 'scripts/dev/bmfts-reference-corpus.ts',
    generatorVersion: REFERENCE_CORPUS_GENERATOR_VERSION,
    spec: {
      name: 'bmfts-reference-tracks-3k',
      version: 1,
      seed: REFERENCE_CORPUS_SEED,
      count: REFERENCE_CORPUS_SIZE,
      tokenizerId: REFERENCE_CORPUS_TOKENIZER_ID,
      storeFields: [...REFERENCE_CORPUS_BMKNOW_STORE_FIELDS],
      variants: REFERENCE_CORPUS_VARIANTS
    },
    variants: {
      'no-lyrics': variantManifest(documents, 'no-lyrics', texts['no-lyrics']),
      'with-lyrics': variantManifest(documents, 'with-lyrics', texts['with-lyrics'])
    }
  }
}

/**
 * Renders the manifest in the repository's canonical JSON style so a fresh
 * generation never leaves a formatting diff under oxfmt.
 *
 * @param manifest - Reference manifest.
 * @returns Manifest text with a trailing newline.
 */
export function renderReferenceManifest(manifest: ReferenceCorpusManifest): string {
  const variantBlock = (key: ReferenceVariant): string => {
    const variant = manifest.variants[key]
    const entries = Object.entries(variant.fieldCharacters)
      .map(([field, count]) => `        ${JSON.stringify(field)}: ${String(count)}`)
      .join(',\n')
    return `    ${JSON.stringify(key)}: {
      "file": ${JSON.stringify(variant.file)},
      "bytes": ${String(variant.bytes)},
      "sha256": ${JSON.stringify(variant.sha256)},
      "documents": ${String(variant.documents)},
      "fieldCharacters": {
${entries}
      },
      "meanCharactersPerDocument": ${String(variant.meanCharactersPerDocument)},
      "bodyLinesMin": ${String(variant.bodyLinesMin)},
      "bodyLinesMax": ${String(variant.bodyLinesMax)},
      "bodyLengthMin": ${String(variant.bodyLengthMin)},
      "bodyLengthMax": ${String(variant.bodyLengthMax)}
    }`
  }
  const specVariants = (['no-lyrics', 'with-lyrics'] as const)
    .map(key => {
      const spec = manifest.spec.variants[key]
      const fields = spec.fields.map(field => JSON.stringify(field)).join(', ')
      return `      ${JSON.stringify(key)}: {
        "fields": [${fields}],
        "body": ${String(spec.body)}
      }`
    })
    .join(',\n')
  const storeFields = manifest.spec.storeFields.map(field => JSON.stringify(field)).join(', ')
  return `{
  "schema": ${String(manifest.schema)},
  "generator": ${JSON.stringify(manifest.generator)},
  "generatorVersion": ${String(manifest.generatorVersion)},
  "spec": {
    "name": ${JSON.stringify(manifest.spec.name)},
    "version": ${String(manifest.spec.version)},
    "seed": ${String(manifest.spec.seed)},
    "count": ${String(manifest.spec.count)},
    "tokenizerId": ${JSON.stringify(manifest.spec.tokenizerId)},
    "storeFields": [${storeFields}],
    "variants": {
${specVariants}
    }
  },
  "variants": {
${variantBlock('no-lyrics')},
${variantBlock('with-lyrics')}
  }
}
`
}

/**
 * Writes both reference variants and the manifest into the package fixtures.
 *
 * @returns Written paths.
 */
export async function writeReferenceCorpus(): Promise<{documents: string[]; manifest: string}> {
  const documents = generateReferenceDocuments()
  const texts = {
    'no-lyrics': serializeReferenceVariant(documents, 'no-lyrics'),
    'with-lyrics': serializeReferenceVariant(documents, 'with-lyrics')
  }
  const manifest = buildReferenceManifest(texts)
  await mkdir(REFERENCE_DIRECTORY, {recursive: true})
  const written: string[] = []
  for (const variant of Object.keys(REFERENCE_CORPUS_VARIANTS) as ReferenceVariant[]) {
    const path = join(REFERENCE_DIRECTORY, `documents.${variant}.jsonl`)
    await writeFile(path, texts[variant])
    written.push(path)
  }
  const manifestPath = join(REFERENCE_DIRECTORY, 'manifest.json')
  await writeFile(manifestPath, renderReferenceManifest(manifest))
  return {documents: written, manifest: manifestPath}
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const written = await writeReferenceCorpus()
  for (const path of [...written.documents, written.manifest]) console.log(`wrote ${path}`)
}
