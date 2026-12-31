import {describe, expect, it} from 'vitest'
import {checksForMode} from './ci-local.js'

function checkNames(mode: string): string[] {
  return (checksForMode(mode) ?? []).map(([name]) => name)
}

describe('ci-local checks', () => {
  it('keeps the full push checks for local pre-push and the Ubuntu job', () => {
    expect(checkNames('push')).toEqual([
      'secrets',
      'build',
      'lint',
      'format',
      'typecheck',
      'host-sdk',
      'proto-drift',
      'readme',
      'changelog',
      'test',
      'e2e',
      'package'
    ])
  })

  it('limits push-runtime to platform- and Node-scoped checks with the same commands', () => {
    const full = new Map(checksForMode('push'))
    const runtime = checksForMode('push-runtime')
    expect(runtime?.map(([name]) => name)).toEqual(['build', 'typecheck', 'test', 'package'])
    for (const [name, command] of runtime ?? []) expect(full.get(name)).toBe(command)
  })

  it('returns undefined for unknown modes', () => {
    expect(checksForMode('unknown')).toBeUndefined()
  })
})
