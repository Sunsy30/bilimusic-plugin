import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import process from 'node:process'
import {describe, expect, it} from 'vitest'
import {
  buildManifest,
  CORPUS_SEED,
  CORPUS_SIZE,
  generateDocuments,
  renderManifest,
  serializeDocuments
} from './bmfts-corpus.js'

const packageDirectory = join(process.cwd(), 'packages/bmfts-minisearch')
const corpusDirectory = join(packageDirectory, 'fixtures/music-3k')

async function readCorpusText(): Promise<string> {
  return readFile(join(corpusDirectory, 'documents.jsonl'), 'utf8')
}

describe('bmfts music corpus', () => {
  it('generates the same bytes on every run', () => {
    expect(serializeDocuments(generateDocuments())).toBe(serializeDocuments(generateDocuments()))
  })

  it('matches the committed fixture byte for byte', async () => {
    const committed = await readCorpusText()
    expect(committed).toBe(serializeDocuments(generateDocuments()))
    expect(committed).not.toContain('\r')
    expect(committed.endsWith('\n')).toBe(true)
  })

  it('describes the fixture in a sidecar manifest', async () => {
    const text = await readCorpusText()
    const manifestText = await readFile(join(corpusDirectory, 'manifest.json'), 'utf8')
    expect(manifestText).toBe(renderManifest(buildManifest(text)))
    const manifest: unknown = JSON.parse(manifestText)
    expect(manifest).toEqual(buildManifest(text))
    const expected = buildManifest(text)
    expect(expected.seed).toBe(CORPUS_SEED)
    expect(expected.count).toBe(CORPUS_SIZE)
    expect(expected.sha256).toMatch(/^[0-9a-f]{64}$/u)
  })

  it('keeps ids unique and the contract fields populated', async () => {
    const documents = (await readCorpusText())
      .trimEnd()
      .split('\n')
      .map(line => JSON.parse(line) as Record<string, unknown>)
    expect(documents).toHaveLength(CORPUS_SIZE)
    expect(new Set(documents.map(document => String(document.id))).size).toBe(CORPUS_SIZE)
    for (const document of documents.slice(0, 3)) {
      for (const field of ['id', 'title', 'artist', 'album', 'body', 'chunkId', 'docId']) {
        expect(typeof document[field]).toBe('string')
      }
      expect(typeof document.lineStart).toBe('number')
    }
  })
})

describe('payload perf budget draft', () => {
  it('points at the committed corpus', async () => {
    const budget = JSON.parse(await readFile(join(packageDirectory, 'perf-budget.json'), 'utf8')) as {
      status: string
      corpus: {documents: string; manifest: string; storeFields: string[]}
    }
    expect(budget.status).toBe('draft')
    expect(budget.corpus.storeFields).toEqual(['chunkId', 'docId', 'title', 'lineStart'])
    const documents = await readFile(join(packageDirectory, budget.corpus.documents), 'utf8')
    expect(documents).toBe(await readCorpusText())
    const manifest: unknown = JSON.parse(await readFile(join(packageDirectory, budget.corpus.manifest), 'utf8'))
    expect(manifest).toEqual(buildManifest(documents))
  })
})
