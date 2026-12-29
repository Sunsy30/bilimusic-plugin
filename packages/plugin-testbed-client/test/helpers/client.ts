import {join} from 'node:path'
import {createTestbed} from '../../src/index.js'
import type {Session, SessionOptions, Testbed, TestbedEnv, TestbedOptions} from '../../src/index.js'
import {makeTempDir, removeDir} from './fixtures.js'
import {startStub} from './stub-server.js'
import type {StubOptions, StubTestbed} from './stub-server.js'

export interface StubClientOptions {
  stub?: StubOptions
  testbed?: Omit<TestbedOptions, 'env'> & {env?: TestbedEnv}
  session?: SessionOptions
  skipOpen?: boolean
}

export interface StubClient {
  readonly dir: string
  readonly tokenFile: string
  readonly stub: StubTestbed
  readonly testbed: Testbed
  readonly session: Session | undefined
  close(): Promise<void>
}

export async function openStubClient(options: StubClientOptions = {}): Promise<StubClient> {
  const dir = await makeTempDir()
  const tokenFile = join(dir, 'control.token')
  const stub = await startStub({tokenFile, ...options.stub})
  const env: TestbedEnv = {
    offline: true,
    ...options.testbed?.env,
    endpoint: {ws: stub.ws, tokenFile}
  }
  const testbed = await createTestbed({...options.testbed, env})
  let session: Session | undefined
  if (options.skipOpen !== true) {
    session = await testbed.openSession({reset: false, ...options.session})
  }
  return {
    dir,
    tokenFile,
    stub,
    testbed,
    session,
    async close(): Promise<void> {
      try {
        await testbed.close()
      } finally {
        try {
          await stub.stop()
        } finally {
          await removeDir(dir)
        }
      }
    }
  }
}

export const sampleState = {
  catalog: null,
  installed: [],
  active: [],
  mcp: null
}

export function applyResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const plan = {
    id: 'plan-1',
    snapshotDigest: 'digest-before',
    installRevision: 'rev-1',
    packages: [
      {
        id: 'demo.target',
        name: 'Demo Target',
        author: {name: 'Demo'},
        version: '2.0.0',
        digest: 'sha-target',
        required: true,
        alreadyActive: false,
        permissions: [{name: 'chapters.read'}]
      }
    ],
    optionalIds: [],
    skipped: {}
  }
  return {
    plan,
    snapshot: sampleState,
    resolved: {'demo.target': '2.0.0'},
    changed: true,
    granted: {'demo.target': [{name: 'chapters.read'}]},
    ...overrides
  }
}
