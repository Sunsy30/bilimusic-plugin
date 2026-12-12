import {readFileSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL} from 'node:url'
import {expect, it} from 'vitest'
import {validatePermissionRequests} from '../../src/permissions.js'
import type {PermissionRequest} from '@bilimusic/plugin-sdk'

interface Cases {
  examples: Record<string, unknown>
  manifestCases: {id: string; manifest: {permissions: PermissionRequest[]}; error: string | null}[]
}
const fixtures = JSON.parse(readFileSync(new URL('./protocols.json', import.meta.url), 'utf8')) as Cases
const source = process.env.BILIMUSIC_SDK_ROOT
type HostContract = typeof import('@bilimusic/plugin-sdk/contract') & {
  validateProtocolPayload?: (kind: string, value: unknown) => unknown
}
const contract = source
  ? ((await import(pathToFileURL(resolve(source, 'contract.mjs')).href)) as HostContract)
  : ((await import('@bilimusic/plugin-sdk/contract')) as HostContract)

// A consumer pinned to the published SDK should accept the original HTML
// manifest and reject packages with newer fields before activation.
for (const {id, manifest, error} of fixtures.manifestCases) {
  it('validates the host manifest case ' + id, () => {
    validatePermissionRequests(manifest.permissions)
    if (error === 'invalid_argument' || (!contract.validateProtocolPayload && id !== 'legacy')) {
      expect(() => contract.validateManifest(manifest)).toThrow()
    } else {
      expect(contract.validateManifest(manifest)).toEqual(manifest)
    }
  })
}
it('checks incoming protocol payloads when the host provides the schema', () => {
  const validate = contract.validateProtocolPayload
  if (!validate) {
    expect(source).toBeUndefined()
    return
  }
  for (const [name, payload] of Object.entries(fixtures.examples)) {
    expect(validate(name, payload)).toEqual(payload)
    expect(() => validate(name, {...Object(payload), unexpected: true})).toThrow()
  }
})
