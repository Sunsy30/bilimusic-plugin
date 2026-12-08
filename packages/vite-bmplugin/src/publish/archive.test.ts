import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {buildPluginArchive} from '@bilimusic/plugin-tools/core'
import {afterEach, beforeEach, describe, expect, it} from 'vitest'
import {findArchivePath, readArchive} from './archive.js'

let projectDir: string

function archiveBytes(): Uint8Array {
  const manifest = {
    format: 'bmplugin/1',
    id: 'author.tool',
    version: '1.0.0',
    hostApiVersion: 2,
    minAppVersion: '0.5.2',
    platforms: ['windows'],
    entry: null,
    permissions: []
  }
  return buildPluginArchive([
    ['manifest.json', Buffer.from(JSON.stringify(manifest))],
    ['code/main.js', Buffer.from('demo')]
  ])
}

async function writeArchive(path: string, bytes = archiveBytes()): Promise<void> {
  await mkdir(dirname(path), {recursive: true})
  await writeFile(path, bytes)
}

beforeEach(async () => {
  projectDir = await mkdtemp(join(tmpdir(), 'vite-bmplugin-archive-'))
})

afterEach(async () => {
  await rm(projectDir, {recursive: true, force: true})
})

describe('archive discovery', () => {
  it('finds the single production archive and reads its manifest and digest', async () => {
    await writeArchive(join(projectDir, 'dist/plugin/production/author.tool-1.0.0.bmplugin'))
    const archive = await readArchive(projectDir)
    expect(archive.manifest.id).toBe('author.tool')
    expect(archive.manifest.version).toBe('1.0.0')
    expect(archive.sha256).toMatch(/^[0-9a-f]{64}$/u)
    expect(archive.bytes.length).toBeGreaterThan(0)
  })

  it('requires an explicit archive when several are present', async () => {
    await writeArchive(join(projectDir, 'dist/plugin/production/author.tool-1.0.0.bmplugin'))
    await writeArchive(join(projectDir, 'dist/plugin/production/author.tool-2.0.0.bmplugin'))
    await expect(readArchive(projectDir)).rejects.toThrow(/Multiple .bmplugin archives/)
    await expect(findArchivePath(projectDir, 'dist/plugin/production/author.tool-2.0.0.bmplugin')).resolves.toMatch(
      /author\.tool-2\.0\.0\.bmplugin$/u
    )
  })

  it('rejects a missing or invalid archive', async () => {
    await expect(readArchive(projectDir)).rejects.toThrow(/run vite build first/)
    await writeArchive(join(projectDir, 'dist/plugin/production/broken.bmplugin'), Buffer.from('not a zip'))
    await expect(readArchive(projectDir)).rejects.toThrow(/Invalid .bmplugin archive/)
    await expect(readArchive(projectDir, 'missing.bmplugin')).rejects.toThrow(/Archive does not exist/)
  })
})
