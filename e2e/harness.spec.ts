import {mkdtemp, readFile, rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterAll, beforeAll, describe, expect, it} from 'vitest'
import {ArtifactRecorder, buildReproCommand, sanitizeArtifactValue} from './fixtures/artifacts.js'
import {test as realHostFixtureTest} from './fixtures/real-host.js'
import {
  ProbePluginProject,
  expectedBusinessProbe,
  probePluginCode,
  probePluginManifest,
  probePluginViewHtml
} from './fixtures/plugin-project.js'

describe('testbed real-host e2e harness', () => {
  it('redacts sensitive keys and bounds large artifact values', () => {
    const sanitized = sanitizeArtifactValue(
      {
        token: 'super-secret',
        nested: {authorization: 'Bearer abc', cookie: 'session=1', label: 'ok'},
        long: 'x'.repeat(30),
        list: [1, 2, 3, 4]
      },
      {maxStringLength: 10, maxArrayLength: 2}
    )
    expect(sanitized).toMatchObject({
      token: '[redacted]',
      nested: {authorization: '[redacted]', cookie: '[redacted]', label: 'ok'}
    })
    const text = JSON.stringify(sanitized)
    expect(text).not.toContain('super-secret')
    expect(text).not.toContain('Bearer abc')
    expect(text).toContain('truncated 20 chars')
    expect(text).toContain('truncated 2 items')
  })

  it('builds a copyable single-test reproduction command', () => {
    const command = buildReproCommand('e2e/real-host/full-flow.spec.ts', 'full-flow/lifecycle (v1)')
    expect(command).toContain('pnpm exec vitest run --project e2e')
    expect(command).toContain('e2e/real-host/full-flow.spec.ts')
    expect(command).toContain('^full-flow/lifecycle \\(v1\\)$')
  })

  it('writes trace, logs, result and screenshots without sensitive field values', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bilimusic-e2e-artifacts-'))
    try {
      const recorder = await ArtifactRecorder.create({
        testName: 'demo scenario',
        testFile: 'e2e/real-host/full-flow.spec.ts',
        rootDir: root,
        runId: 'run-1'
      })
      recorder.event('request', {token: 'super-secret-token', header: {authorization: 'Bearer hidden'}})
      recorder.gap('plugin-business', 'eval disabled')
      const screenshot = await recorder.recordScreenshot('demo shot', new Uint8Array([137, 80, 78, 71]))
      expect(screenshot.bytes).toBe(4)
      expect(screenshot.sha256).toHaveLength(64)
      await recorder.finish()

      const trace = await readFile(join(recorder.directory, 'trace.ndjson'), 'utf8')
      const logs = await readFile(join(recorder.directory, 'logs.txt'), 'utf8')
      const resultText = await readFile(join(recorder.directory, 'result.json'), 'utf8')
      const result = JSON.parse(resultText) as {
        status: string
        gaps: Array<{area: string}>
        artifacts: {screenshots: Array<{path: string}>}
      }
      expect(trace).not.toContain('super-secret-token')
      expect(trace).not.toContain('Bearer hidden')
      expect(trace).toContain('[redacted]')
      expect(logs).toContain('plugin-business')
      expect(result.status).toBe('passed')
      expect(result.gaps).toEqual([expect.objectContaining({area: 'plugin-business'})])
      expect(result.artifacts.screenshots[0]?.path).toBe('demo-shot.png')
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('records failed attempts with sanitized errors and repro metadata', async () => {
    const root = await mkdtemp(join(tmpdir(), 'bilimusic-e2e-artifacts-'))
    try {
      const recorder = await ArtifactRecorder.create({
        testName: 'failing scenario',
        testFile: 'e2e/real-host/full-flow.spec.ts',
        rootDir: root,
        runId: 'run-2'
      })
      recorder.markFailed([new Error('boom')])
      await recorder.finish()
      const result = JSON.parse(await readFile(join(recorder.directory, 'result.json'), 'utf8')) as {
        status: string
        repro: string
        errors: unknown[]
      }
      expect(result.status).toBe('failed')
      expect(result.repro).toContain('vitest run --project e2e')
      expect(result.errors).toHaveLength(1)
    } finally {
      await rm(root, {recursive: true, force: true})
    }
  })

  it('generates versioned plugin builds with a deterministic pure probe', () => {
    const manifest = probePluginManifest('2.0.0')
    expect(manifest).toMatchObject({
      id: 'e2e.probe',
      version: '2.0.0',
      entry: 'code/main.js',
      permissions: [{name: 'views.open', scope: {renderers: ['webview']}}],
      contributes: {
        views: [{id: 'home', title: 'e2e.probe', presentation: 'page', renderer: 'webview', entry: 'views/home.html'}]
      }
    })
    expect(manifest.platforms).toContain('android')
    const html = probePluginViewHtml('2.0.0')
    expect(html).toContain('<title>e2e.probe</title>')
    expect(html).toContain('data-plugin-id="e2e.probe"')
    expect(html).toContain('data-version="2.0.0"')
    expect(html).toContain('probe:2.0.0')
    const code = probePluginCode('2.0.0')
    expect(code).toContain('export function businessProbe()')
    expect(code).toContain('probe:2.0.0')
    expect(expectedBusinessProbe('2.0.0')).toEqual({
      plugin: 'e2e.probe',
      version: '2.0.0',
      label: 'probe:2.0.0',
      activationCount: 1
    })
  })

  it('writes the probe manifest, backend entry and declared WebView page', async () => {
    const project = await ProbePluginProject.create()
    try {
      const buildDir = join(project.directory, 'dist/plugin/dev/build')
      const manifest = JSON.parse(await readFile(join(buildDir, 'manifest.json'), 'utf8')) as {
        contributes?: {views?: Array<{id: string; entry: string}>}
      }
      expect(manifest.contributes?.views).toEqual([expect.objectContaining({id: 'home', entry: 'views/home.html'})])
      const html = await readFile(join(buildDir, 'views/home.html'), 'utf8')
      expect(html).toBe(probePluginViewHtml('1.0.0'))
      const entry = await readFile(join(buildDir, 'code/main.js'), 'utf8')
      expect(entry).toContain('export function businessProbe()')
    } finally {
      await project.dispose()
    }
  })

  it('writes manifest dependencies and local dependency packages for patchInstall', async () => {
    const project = await ProbePluginProject.create()
    try {
      const dependencyId = 'e2e.dep'
      await project.writeBuild('1.0.0', {dependencies: [{id: dependencyId, range: '^1.0.0'}]})
      await project.addLocalDependency({id: dependencyId, version: '1.0.0'})

      const targetBuild = join(project.directory, 'dist/plugin/dev/build')
      const manifest = JSON.parse(await readFile(join(targetBuild, 'manifest.json'), 'utf8')) as {
        dependencies?: Array<{id: string; range: string}>
      }
      expect(manifest.dependencies).toEqual([{id: dependencyId, range: '^1.0.0'}])

      const config = await readFile(join(project.root, 'bmplugin.config.mjs'), 'utf8')
      expect(config).toContain('"./deps/e2e.dep"')
      expect(config).toContain('"range":"^1.0.0"')
      expect(project.localDependencyPath(dependencyId)).toBe('./deps/e2e.dep')

      const dependencyBuild = join(project.root, 'deps', dependencyId)
      const dependencyManifest = JSON.parse(await readFile(join(dependencyBuild, 'manifest.json'), 'utf8')) as {
        id: string
        version: string
        permissions: unknown[]
      }
      expect(dependencyManifest).toMatchObject({id: dependencyId, version: '1.0.0', permissions: []})
      expect(await readFile(join(dependencyBuild, 'code/main.js'), 'utf8')).toContain('export function activate()')

      await project.writeDependencyBuild(dependencyId, '2.0.0')
      const updated = JSON.parse(await readFile(join(dependencyBuild, 'manifest.json'), 'utf8')) as {
        version: string
      }
      expect(updated.version).toBe('2.0.0')
    } finally {
      await project.dispose()
    }
  })
})

describe('real-host fixture artifact outcomes', () => {
  let root: string
  let failedDirectory: string | undefined
  const previousRoot = process.env.BILIMUSIC_E2E_ARTIFACTS_DIR

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'bilimusic-e2e-fixture-'))
    process.env.BILIMUSIC_E2E_ARTIFACTS_DIR = root
  })

  afterAll(async () => {
    if (previousRoot === undefined) delete process.env.BILIMUSIC_E2E_ARTIFACTS_DIR
    else process.env.BILIMUSIC_E2E_ARTIFACTS_DIR = previousRoot
    await rm(root, {recursive: true, force: true})
  })

  realHostFixtureTest.fails('records a failed test body before finishing artifacts', async ({e2eArtifacts}) => {
    failedDirectory = e2eArtifacts.directory
    await e2eArtifacts.step('failing step', () => {
      throw new Error('boom')
    })
  })

  it('writes failed status and sanitized errors for the failed attempt', async () => {
    expect(failedDirectory).toBeDefined()
    const result = JSON.parse(await readFile(join(failedDirectory ?? '', 'result.json'), 'utf8')) as {
      status: string
      errors?: unknown[]
    }
    expect(result.status).toBe('failed')
    expect(result.errors).toHaveLength(1)
    expect(JSON.stringify(result.errors)).toContain('boom')
  })
})
