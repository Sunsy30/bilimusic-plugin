import {existsSync, readFileSync} from 'node:fs'
import {createRequire} from 'node:module'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {describe, expect, it} from 'vitest'

const packageRoot = fileURLToPath(new URL('..', import.meta.url))
const require = createRequire(join(packageRoot, 'package.json'))
const packageJson = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
  dependencies?: Record<string, string>
}

function packageDirectory(name: string, entry: string): string {
  let directory = dirname(entry)
  while (true) {
    const manifestPath = join(directory, 'package.json')
    if (existsSync(manifestPath)) {
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {name?: string}
      if (manifest.name === name) return directory
    }
    const parent = dirname(directory)
    if (parent === directory) throw new Error(`cannot find the package root for ${name}`)
    directory = parent
  }
}

describe('published metadata', () => {
  it('has exactly one runtime dependency', () => {
    expect(Object.keys(packageJson.dependencies ?? {})).toEqual(['@bufbuild/protobuf'])
  })

  it('keeps the runtime dependency free of transitive dependencies', () => {
    const protobuf = JSON.parse(
      readFileSync(
        join(packageDirectory('@bufbuild/protobuf', require.resolve('@bufbuild/protobuf')), 'package.json'),
        'utf8'
      )
    ) as {dependencies?: Record<string, string>}
    expect(Object.keys(protobuf.dependencies ?? {})).toEqual([])
  })
})
