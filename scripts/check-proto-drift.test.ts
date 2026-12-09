import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach, describe, expect, it} from 'vitest'
import {compareGenerated, normalize} from './check-proto-drift.js'

const roots: string[] = []

async function tree(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'proto-drift-'))
  roots.push(directory)
  for (const [path, contents] of Object.entries(files)) {
    const file = join(directory, path)
    await mkdir(join(file, '..'), {recursive: true})
    await writeFile(file, contents, 'utf8')
  }
  return directory
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

describe('proto drift', () => {
  it('ignores line endings and trailing whitespace', async () => {
    const committed = await tree({'bmfts/v1/envelope_pb.ts': 'a  \r\nb\r\n'})
    const generated = await tree({'bmfts/v1/envelope_pb.ts': 'a\nb'})
    expect(compareGenerated(committed, generated)).toEqual([])
  })

  it('reports changed output with the regeneration command', async () => {
    const committed = await tree({'envelope_pb.ts': 'old\n'})
    const generated = await tree({'envelope_pb.ts': 'new\n'})
    const problems = compareGenerated(committed, generated).join('\n')
    expect(problems).toContain('envelope_pb.ts differs from the committed output')
    expect(problems).toContain('generate:proto')
  })

  it('reports generated files that were not committed', async () => {
    const committed = await tree({'keep.ts': 'same\n'})
    const generated = await tree({'keep.ts': 'same\n', 'new_pb.ts': 'new\n'})
    expect(compareGenerated(committed, generated).join('\n')).toContain('new_pb.ts is not committed')
  })

  it('reports committed files that are no longer generated', async () => {
    const committed = await tree({'keep.ts': 'same\n', 'stale_pb.ts': 'old\n'})
    const generated = await tree({'keep.ts': 'same\n'})
    expect(compareGenerated(committed, generated).join('\n')).toContain('stale_pb.ts is no longer generated')
  })

  it('normalizes line endings and trailing blank lines', () => {
    expect(normalize('a\r\nb  \r\n\r\n')).toBe('a\nb\n')
  })
})
