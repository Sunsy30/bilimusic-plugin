import {mkdtemp, readdir, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {createFileIndexStore} from './node-store.js'
import {defineIndexStoreContractTests} from './store.test-support.js'

const directories: string[] = []

async function temporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'bmfts-store-'))
  directories.push(directory)
  return directory
}

afterEach(async () => {
  for (const directory of directories.splice(0)) await rm(directory, {recursive: true, force: true})
})

defineIndexStoreContractTests('file index store', async () => createFileIndexStore(await temporaryDirectory()))

describe('file index store specifics', () => {
  it('creates the directory lazily and leaves no temporary files behind', async () => {
    const directory = join(await temporaryDirectory(), 'nested', 'root')
    const store = createFileIndexStore(directory)

    await expect(store.list('')).resolves.toEqual([])
    await expect(store.read('a')).resolves.toBeNull()
    await store.write('a', new Uint8Array([1]))
    await store.write('a', new Uint8Array([2]))

    const names = await readdir(directory)
    expect(names.filter(name => name.startsWith('.tmp-'))).toEqual([])
    expect(names).toHaveLength(1)
    await expect(store.read('a')).resolves.toEqual(new Uint8Array([2]))
  })

  it('ignores files that are not store entries', async () => {
    const directory = await temporaryDirectory()
    const store = createFileIndexStore(directory)
    await store.write('a', new Uint8Array([1]))
    await writeFile(join(directory, 'notes.txt'), 'x')

    await expect(store.list('')).resolves.toMatchObject([{key: 'a'}])
  })
})
