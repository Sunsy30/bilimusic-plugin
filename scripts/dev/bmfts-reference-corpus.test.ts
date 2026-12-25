import {createHash} from 'node:crypto'
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import process from 'node:process'
import {describe, expect, it} from 'vitest'
import {
  buildReferenceManifest,
  generateReferenceDocuments,
  REFERENCE_CORPUS_BMKNOW_STORE_FIELDS,
  REFERENCE_CORPUS_SEED,
  REFERENCE_CORPUS_SIZE,
  REFERENCE_CORPUS_TOKENIZER_ID,
  REFERENCE_CORPUS_VARIANTS,
  type ReferenceCorpusManifest,
  type ReferenceVariant,
  renderReferenceManifest,
  serializeReferenceVariant
} from './bmfts-reference-corpus.js'

const packageDirectory = join(process.cwd(), 'packages/bmfts-minisearch')
const corpusDirectory = join(packageDirectory, 'fixtures/reference-tracks-3k')
const variants = Object.keys(REFERENCE_CORPUS_VARIANTS) as ReferenceVariant[]

async function readVariant(variant: ReferenceVariant): Promise<string> {
  return readFile(join(corpusDirectory, `documents.${variant}.jsonl`), 'utf8')
}

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex')
}

describe('bmfts reference corpus', () => {
  it('generates the same bytes on every run', () => {
    const first = generateReferenceDocuments()
    const second = generateReferenceDocuments()
    for (const variant of variants) {
      expect(serializeReferenceVariant(first, variant)).toBe(serializeReferenceVariant(second, variant))
    }
  })

  it('matches both committed fixtures byte for byte', async () => {
    const documents = generateReferenceDocuments()
    for (const variant of variants) {
      const committed = await readVariant(variant)
      expect(committed).toBe(serializeReferenceVariant(documents, variant))
      expect(committed).not.toContain('\r')
      expect(committed.endsWith('\n')).toBe(true)
    }
  })

  it('describes the fixtures in a sidecar manifest', async () => {
    const texts = {
      'no-lyrics': await readVariant('no-lyrics'),
      'with-lyrics': await readVariant('with-lyrics')
    }
    const expected = buildReferenceManifest(texts)
    const manifestText = await readFile(join(corpusDirectory, 'manifest.json'), 'utf8')
    expect(manifestText).toBe(renderReferenceManifest(expected))
    const manifest = JSON.parse(manifestText) as ReferenceCorpusManifest
    expect(manifest).toEqual(expected)
    expect(manifest.spec.seed).toBe(REFERENCE_CORPUS_SEED)
    expect(manifest.spec.count).toBe(REFERENCE_CORPUS_SIZE)
    expect(manifest.spec.tokenizerId).toBe(REFERENCE_CORPUS_TOKENIZER_ID)
    expect(manifest.spec.storeFields).toEqual([...REFERENCE_CORPUS_BMKNOW_STORE_FIELDS])
    for (const variant of variants) {
      expect(manifest.variants[variant].bytes).toBe(Buffer.byteLength(texts[variant], 'utf8'))
      expect(manifest.variants[variant].sha256).toBe(sha256(texts[variant]))
      expect(manifest.variants[variant].sha256).toMatch(/^[0-9a-f]{64}$/u)
    }
  })

  it('keeps ids unique and variant fields populated', async () => {
    for (const variant of variants) {
      const documents = (await readVariant(variant))
        .trimEnd()
        .split('\n')
        .map(line => JSON.parse(line) as Record<string, unknown>)
      expect(documents).toHaveLength(REFERENCE_CORPUS_SIZE)
      expect(new Set(documents.map(document => String(document.id))).size).toBe(REFERENCE_CORPUS_SIZE)
      expect(documents[0]?.id).toBe('track-0001')
      expect(documents.at(-1)?.id).toBe('track-3000')
      const hasBody = REFERENCE_CORPUS_VARIANTS[variant].body
      for (const document of documents.slice(0, 3)) {
        for (const field of ['id', 'title', 'artist', 'album', 'chunkId', 'docId']) {
          expect(typeof document[field]).toBe('string')
        }
        expect(typeof document.lineStart).toBe('number')
        expect(typeof document.body === 'string').toBe(hasBody)
      }
    }
  })
})

describe('payload perf budget', () => {
  it('points at the reference corpus and records the host gate definitions', async () => {
    const budget = JSON.parse(await readFile(join(packageDirectory, 'perf-budget.json'), 'utf8')) as {
      status: string
      updatedBy: string
      corpus: {
        name: string
        manifest: string
        variants: Record<ReferenceVariant, string>
        tokenizerId: string
        storeFieldsVariants: string[][]
      }
      codecs: string[]
      gates: {
        envelopeMaxBytes: {maxBytes: number; cases: {corpus: string; codec: string; storeFields: string[]}[]}
        open: {
          maxMs: number
          maxPeakHeapBytes: number
          codecs: string[]
          samplesMin: number
          samplesMax: number
          borderlineMs: number[]
        }
        phase1Relative: {
          subject: string
          baseline: string
          openMaxRatio: number
          openMaxRatioMode: string
          openPeakHeapMaxRatio: number
        }
      }
      targets: {serializeMs: number; reindexStopMs: number; reindexStopCodecs: string[]}
      recorded: {bundle: {gate: boolean}}
    }
    expect(budget.status).toBe('measured')
    expect(budget.updatedBy).toBe('FTS-17b')
    expect(budget.corpus.name).toBe('bmfts-reference-tracks-3k')
    expect(budget.corpus.tokenizerId).toBe(REFERENCE_CORPUS_TOKENIZER_ID)
    expect(budget.corpus.storeFieldsVariants).toEqual([[], [...REFERENCE_CORPUS_BMKNOW_STORE_FIELDS]])
    const manifest = JSON.parse(
      await readFile(join(packageDirectory, budget.corpus.manifest), 'utf8')
    ) as ReferenceCorpusManifest
    expect(manifest.spec.name).toBe(budget.corpus.name)
    expect(manifest.spec.tokenizerId).toBe(budget.corpus.tokenizerId)
    for (const variant of variants) {
      const documents = await readFile(join(packageDirectory, budget.corpus.variants[variant]), 'utf8')
      expect(documents).toBe(await readVariant(variant))
    }
    expect(budget.codecs).toEqual(['json', 'json-deflate', 'frozen', 'frozen-deflate'])
    expect(budget.gates.envelopeMaxBytes).toMatchObject({
      maxBytes: 100_000,
      cases: [{corpus: 'no-lyrics', codec: 'frozen-deflate', storeFields: []}]
    })
    expect(budget.gates.envelopeMaxBytes.cases).toHaveLength(1)
    expect(budget.gates.open).toMatchObject({
      maxMs: 300,
      maxPeakHeapBytes: 8_388_608,
      codecs: ['frozen', 'frozen-deflate'],
      samplesMin: 3,
      samplesMax: 5,
      borderlineMs: [285, 315]
    })
    expect(budget.gates.phase1Relative).toMatchObject({
      subject: 'json-deflate',
      baseline: 'json',
      openMaxRatio: 1.1,
      openMaxRatioMode: 'advisory',
      openPeakHeapMaxRatio: 1.2
    })
    expect(budget.targets).toMatchObject({
      serializeMs: 300,
      reindexStopMs: 2000,
      reindexStopCodecs: ['frozen-deflate']
    })
    expect(budget.recorded.bundle.gate).toBe(false)
  })
})
