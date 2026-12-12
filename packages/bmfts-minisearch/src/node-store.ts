/// <reference types="node" />
/* eslint-disable security/detect-non-literal-fs-filename -- paths are intentionally caller-provided: the directory comes from the adapter configuration and key segments are base64url-encoded before joining, so callers cannot traverse outside it. */
import {mkdir, readdir, readFile, rename, stat, unlink, writeFile} from 'node:fs/promises'
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import type {IndexEntry, IndexStore} from '@sunsy30-repo/bmfts'
import {compareKeys, expectStoreBytes, expectStoreKey} from './store-utils.js'

const KEY_PREFIX = 'k_'

function isNotFound(error: unknown): boolean {
  return typeof error === 'object' && error !== null && (error as {code?: unknown}).code === 'ENOENT'
}

function fileNameFor(key: string): string {
  return KEY_PREFIX + Buffer.from(key, 'utf8').toString('base64url')
}

function keyFor(fileName: string): string | undefined {
  if (!fileName.startsWith(KEY_PREFIX)) return undefined
  const encoded = fileName.slice(KEY_PREFIX.length)
  const key = Buffer.from(encoded, 'base64url').toString('utf8')
  // Reject foreign files whose names happen to share the prefix.
  return fileNameFor(key) === fileName ? key : undefined
}

async function entryFor(directory: string, name: string, prefix: string): Promise<IndexEntry | undefined> {
  const key = keyFor(name)
  if (key === undefined || !key.startsWith(prefix)) return undefined
  try {
    const info = await stat(join(directory, name))
    return {key, bytes: info.size, updatedAt: Math.floor(info.mtimeMs)}
  } catch (error) {
    // A concurrent delete between readdir and stat removes the entry from this listing.
    if (isNotFound(error)) return undefined
    throw error
  }
}

/**
 * Creates an {@link IndexStore} backed by one file per key under `directory`.
 * Writes go to a temporary file in the same directory and are renamed over the
 * target, so readers see either the old or the new value. Keys are encoded as
 * base64url file names, so path-like and unicode keys are safe; keys share the
 * UTF-8 byte limit from `expectStoreKey` so file names stay within the
 * file-system name limit on every platform.
 *
 * The directory is created lazily; reading or listing a missing directory
 * behaves like an empty store.
 *
 * @param directory - Directory that holds the key files.
 * @returns A file-backed store using only the four base contract methods.
 */
export function createFileIndexStore(directory: string): IndexStore {
  return {
    async read(key: string): Promise<Uint8Array | null> {
      try {
        // Copy out of Buffer so callers always receive a plain Uint8Array and
        // mutating it cannot affect another read.
        return new Uint8Array(await readFile(join(directory, fileNameFor(expectStoreKey(key)))))
      } catch (error) {
        if (isNotFound(error)) return null
        throw error
      }
    },

    async write(key: string, bytes: Uint8Array): Promise<void> {
      const target = join(directory, fileNameFor(expectStoreKey(key)))
      const temporary = join(directory, `.tmp-${randomUUID()}`)
      await mkdir(directory, {recursive: true})
      await writeFile(temporary, expectStoreBytes(bytes), {mode: 0o600})
      try {
        await rename(temporary, target)
      } catch (error) {
        await unlink(temporary).catch(() => undefined)
        throw error
      }
    },

    async delete(key: string): Promise<void> {
      try {
        await unlink(join(directory, fileNameFor(expectStoreKey(key))))
      } catch (error) {
        if (!isNotFound(error)) throw error
      }
    },

    async list(prefix: string): Promise<IndexEntry[]> {
      const normalized = expectStoreKey(prefix)
      let names
      try {
        names = await readdir(directory, {withFileTypes: true})
      } catch (error) {
        if (isNotFound(error)) return []
        throw error
      }
      const found = await Promise.all(
        names.filter(name => name.isFile()).map(name => entryFor(directory, name.name, normalized))
      )
      return found
        .filter((entry): entry is IndexEntry => entry !== undefined)
        .sort((left, right) => compareKeys(left.key, right.key))
    }
  }
}
