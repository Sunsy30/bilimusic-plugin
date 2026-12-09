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

function packageDirectory(entry: string): string {
  let directory = dirname(entry)
  while (!existsSync(join(directory, 'package.json'))) directory = dirname(directory)
  return directory
}

describe('published metadata', () => {
  it('has exactly one runtime dependency', () => {
    expect(Object.keys(packageJson.dependencies ?? {})).toEqual(['@bufbuild/protobuf'])
  })

  it('keeps the runtime dependency free of transitive dependencies', () => {
    const protobuf = JSON.parse(
      readFileSync(join(packageDirectory(require.resolve('@bufbuild/protobuf')), 'package.json'), 'utf8')
    ) as {dependencies?: Record<string, string>}
    expect(Object.keys(protobuf.dependencies ?? {})).toEqual([])
  })
})
