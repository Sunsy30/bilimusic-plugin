import {fileURLToPath} from 'node:url'
import {ESLint} from 'eslint'
import {describe, expect, it} from 'vitest'

// Guards the public API documentation gate: an undocumented export or an
// undocumented member of an exported type must fail lint for every published
// entry, including the hand-written client declarations.

const root = fileURLToPath(new URL('../..', import.meta.url))
const eslint = new ESLint({cwd: root})
const publicEntries = [
  'packages/vite-bmplugin/src/index.ts',
  'packages/vite-bmplugin/src/config.ts',
  'packages/vite-bmplugin/src/configuration.ts',
  'packages/bmfts-minisearch/src/engine.ts',
  'packages/bmfts-minisearch/src/index.ts',
  'packages/bmfts-minisearch/src/tokenizers.ts',
  'packages/bmfts-minisearch/src/store.ts',
  'packages/bmfts-minisearch/src/node-store.ts',
  'packages/create-bmplugin/src/index.ts',
  'packages/fts/src/config.ts',
  'packages/fts/src/types.ts'
]

async function jsdocErrors(filePath: string, text: string): Promise<number> {
  const results = await eslint.lintText(text, {filePath})
  const result = results[0]
  if (result === undefined) throw new Error(`ESLint returned no result for ${filePath}`)
  return result.messages.filter(message => message.ruleId === 'jsdoc/require-jsdoc').length
}

describe('JSDoc gate', {timeout: 60_000}, () => {
  it.each(publicEntries)('requires docs on exports and exported type members in %s', async filePath => {
    const source = `export interface Undocumented {
  value: string
}

/** Documented type. */
export interface PartiallyDocumented {
  /** Documented member. */
  good: string
  bad: string
}

/** Documented type. */
export interface NestedMembers {
  /** Documented member. */
  value: {
    /** Documented nested member. */
    good: string
    bad: string
  }
}

/** Documented alias. */
export type AliasMembers = {
  /** Documented member. */
  good: string
  bad: string
}
`
    // Two for the undocumented interface (declaration and member), then one
    // each for the undocumented member of the partially documented interface,
    // the nested type literal, and the exported type alias.
    expect(await jsdocErrors(filePath, source)).toBe(5)
  })

  it('covers the client virtual module declarations', async () => {
    expect(await jsdocErrors('packages/vite-bmplugin/client.d.ts', 'export function undocumented(): void\n')).toBe(1)
  })

  it('leaves internal modules out of the gate', async () => {
    const source = 'export interface InternalShape {\n  value: string\n}\n'
    expect(await jsdocErrors('packages/vite-bmplugin/src/validation.ts', source)).toBe(0)
  })
})
