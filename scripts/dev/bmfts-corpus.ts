#!/usr/bin/env node
// Generates the deterministic music corpus used by the bmfts-minisearch size
// and open() budgets. The committed fixture must equal the generator output
// byte for byte; bmfts-corpus.test.ts regenerates it and compares.
//
// Run `pnpm corpus:generate` after an intentional generator change, then review
// the manifest diff (count, seed, sha256, bytes) in the same PR.
import {createHash} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {dirname, join} from 'node:path'
import process from 'node:process'
import {fileURLToPath, pathToFileURL} from 'node:url'

/** Bump when a generator change intentionally alters the fixture bytes. */
export const CORPUS_GENERATOR_VERSION = 1

/** Fixed seed; changing it produces a different corpus and requires a budget review. */
export const CORPUS_SEED = 1_592_590_337

/** Number of tracks in the fixture. */
export const CORPUS_SIZE = 3000

const CORPUS_DIRECTORY = join(
  dirname(fileURLToPath(import.meta.url)),
  '../../packages/bmfts-minisearch/fixtures/music-3k'
)

// 64 common Han characters keep the bigram vocabulary near the 2.8k unique
// terms of the P0 spike while staying deterministic and side-effect free.
const HAN_CHARACTERS = [
  ...'音乐旋律节奏和声编曲歌手专辑巡演钢琴吉他鼓点录音混音母带民谣摇滚爵士古典电子现场舞台灯光音响贝斯鼓手合唱独奏',
  ...'城市夜色清晨海边雨天阳光夏天秋天冬天故事回忆远方旅行朋友时间世界心情自由梦想温柔安静热闹'
].slice(0, 64)

const KANA_WORDS = [
  'メロディ',
  'リズム',
  'アルバム',
  'ライブ',
  'きらきら',
  'ゆめ',
  'うた',
  'おと',
  'ハーモニー',
  'ステージ'
]

const ENGLISH_WORDS = [
  'listen',
  'music',
  'podcast',
  'album',
  'live',
  'tour',
  'studio',
  'remix',
  'acoustic',
  'chorus',
  'rhythm',
  'melody',
  'session',
  'record',
  'single',
  'track',
  'vinyl',
  'radio',
  'concert',
  'encore',
  'guitar',
  'piano',
  'drum',
  'bass',
  'vocal',
  'sample',
  'beat',
  'mix',
  'master',
  'reverb'
]

/** Document shape stored in `documents.jsonl`. */
export interface CorpusDocument {
  id: string
  title: string
  artist: string
  album: string
  body: string
  chunkId: string
  docId: string
  lineStart: number
}

/** Sidecar metadata that pins the fixture to this generator. */
export interface CorpusManifest {
  schema: 1
  generator: string
  generatorVersion: number
  seed: number
  count: number
  fields: string[]
  storeFields: string[]
  documents: string
  sha256: string
  bytes: number
}

/** Deterministic 32-bit PRNG (mulberry32); no Math.random anywhere. */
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

function hanRun(random: () => number, length: number): string {
  let text = ''
  for (let index = 0; index < length; index += 1) text += pick(random, HAN_CHARACTERS)
  return text
}

function words(random: () => number, count: number, pool: readonly string[]): string[] {
  const result: string[] = []
  for (let index = 0; index < count; index += 1) result.push(pick(random, pool))
  return result
}

/**
 * Generates the corpus in memory. The result order is stable, so callers can
 * serialize it directly.
 *
 * @returns 3,000 documents in id order.
 */
export function generateDocuments(): CorpusDocument[] {
  const random = mulberry32(CORPUS_SEED)
  const documents: CorpusDocument[] = []
  for (let index = 0; index < CORPUS_SIZE; index += 1) {
    const id = `t${String(index + 1).padStart(4, '0')}`
    const kana = words(random, 2, KANA_WORDS).join(' ')
    documents.push({
      id,
      title: `${hanRun(random, 8)} ${words(random, 2, ENGLISH_WORDS).join(' ')}`,
      artist: `${hanRun(random, 3)} ${words(random, 2, ENGLISH_WORDS).join(' ')}`,
      album: `${hanRun(random, 6)} ${words(random, 1, ENGLISH_WORDS).join(' ')}`,
      body: `${hanRun(random, 130)} ${kana} ${words(random, 10, ENGLISH_WORDS).join(' ')}`,
      chunkId: `${id}:0`,
      docId: id,
      lineStart: index * 3 + 1
    })
  }
  return documents
}

/**
 * Serializes documents as JSON Lines with a trailing newline, so the fixture has
 * one reviewable line per document.
 *
 * @param documents - Documents to serialize.
 * @returns UTF-8 text of the fixture.
 */
export function serializeDocuments(documents: readonly CorpusDocument[]): string {
  return documents.map(document => JSON.stringify(document)).join('\n') + '\n'
}

/**
 * Builds the sidecar manifest for a serialized corpus.
 *
 * @param text - Exact fixture text.
 * @returns Manifest with the byte count and SHA-256 of `text`.
 */
export function buildManifest(text: string): CorpusManifest {
  return {
    schema: 1,
    generator: 'scripts/dev/bmfts-corpus.ts',
    generatorVersion: CORPUS_GENERATOR_VERSION,
    seed: CORPUS_SEED,
    count: CORPUS_SIZE,
    fields: ['title', 'artist', 'album', 'body'],
    storeFields: ['chunkId', 'docId', 'title', 'lineStart'],
    documents: 'documents.jsonl',
    sha256: createHash('sha256').update(text, 'utf8').digest('hex'),
    bytes: Buffer.byteLength(text, 'utf8')
  }
}

/**
 * Renders the manifest in the repository's canonical JSON style: two-space
 * indentation with short primitive arrays on one line, matching oxfmt so a
 * fresh generation never leaves a formatting diff.
 *
 * @param manifest - Manifest to render.
 * @returns Manifest text with a trailing newline.
 */
function inlineArray(values: readonly string[]): string {
  return `[${values.map(value => JSON.stringify(value)).join(', ')}]`
}

export function renderManifest(manifest: CorpusManifest): string {
  return `{
  "schema": ${String(manifest.schema)},
  "generator": ${JSON.stringify(manifest.generator)},
  "generatorVersion": ${String(manifest.generatorVersion)},
  "seed": ${String(manifest.seed)},
  "count": ${String(manifest.count)},
  "fields": ${inlineArray(manifest.fields)},
  "storeFields": ${inlineArray(manifest.storeFields)},
  "documents": ${JSON.stringify(manifest.documents)},
  "sha256": ${JSON.stringify(manifest.sha256)},
  "bytes": ${String(manifest.bytes)}
}
`
}

/**
 * Writes the fixture and manifest next to the package. The directory is
 * git-tracked; generated files are never packed into the npm tarball.
 *
 * @returns Paths written.
 */
export async function writeCorpus(): Promise<{documents: string; manifest: string}> {
  const text = serializeDocuments(generateDocuments())
  const manifest = buildManifest(text)
  const documents = join(CORPUS_DIRECTORY, manifest.documents)
  const manifestPath = join(CORPUS_DIRECTORY, 'manifest.json')
  await mkdir(CORPUS_DIRECTORY, {recursive: true})
  await writeFile(documents, text)
  await writeFile(manifestPath, renderManifest(manifest))
  return {documents, manifest: manifestPath}
}

const entry = process.argv[1]
if (entry !== undefined && import.meta.url === pathToFileURL(entry).href) {
  const written = await writeCorpus()
  console.log(`wrote ${written.documents}`)
  console.log(`wrote ${written.manifest}`)
}
