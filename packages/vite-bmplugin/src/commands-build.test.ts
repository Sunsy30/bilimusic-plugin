import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {readPluginArchive} from '@bilimusic/plugin-tools/core'
import * as ts from 'typescript'
import {build, createBuilder, createLogger, type Logger, type UserConfig} from 'vite'
import {afterEach, describe, expect, it} from 'vitest'
import {bilimusic} from './index.js'

const roots: string[] = []

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

async function fixture(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'vite-bmplugin-commands-'))
  roots.push(root)
  for (const [path, content] of Object.entries(files)) await write(root, path, content)
  return root
}

async function runBuild(root: string, options: UserConfig = {}): Promise<void> {
  await build({
    root,
    configFile: false,
    logLevel: 'silent',
    ...options,
    plugins: [bilimusic()]
  })
}

async function runBuildApp(root: string): Promise<void> {
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [bilimusic()]
  })
  await builder.buildApp()
}

async function archiveFor(root: string) {
  const bytes = new Uint8Array(await readFile(join(root, 'dist/plugin/production/author.commands-1.0.0.bmplugin')))
  return readPluginArchive(bytes)
}

const base = {
  'package.json': '{"name": "author.commands", "version": "1.0.0", "type": "module"}\n',
  'bmplugin.config.ts': "export default {manifest: {id: 'author.commands'}}\n"
}

const command =
  "export default {\n  kind: 'command',\n  manifest: {title: 'Hello'},\n  handler: (sdk, args, context) => [sdk.marker, args, context]\n}\n"

const importsCommands =
  "import {registerCommands} from 'virtual:bmplugin/commands'\nexport const activate = (sdk: never): void => registerCommands(sdk)\n"

const importsNothing = 'export const activate = (): void => {}\n'

const viewImportsCommands =
  "import {registerCommands} from 'virtual:bmplugin/commands'\nexport const register = (): void => registerCommands({} as never)\n"

const viewsBase = {
  ...base,
  'bmplugin.config.ts': "export default {manifest: {id: 'author.commands', platforms: ['windows']}}\n",
  'src/main.ts': importsNothing,
  'src/commands/hello.ts': command,
  'src/views/home/view.config.ts': "export default {kind: 'view', title: 'Home'}\n",
  'src/views/home/index.html':
    '<!doctype html>\n<html><head><title>Home</title></head><body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n',
  'src/views/home/main.ts': viewImportsCommands
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, {recursive: true, force: true})))
})

function captureWarnings(): {logger: Logger; warnings: string[]} {
  const warnings: string[] = []
  const logger = createLogger()
  logger.warn = message => {
    warnings.push(message)
  }
  return {logger, warnings}
}

describe('bilimusic virtual commands module', () => {
  it('registers discovered commands through virtual:bmplugin/commands', async () => {
    const root = await fixture({...base, 'src/commands/hello.ts': command, 'src/main.ts': importsCommands})
    await runBuild(root)

    const archive = await archiveFor(root)
    expect(archive.manifest.contributes?.commands).toEqual([{id: 'hello', title: 'Hello'}])
    const code = new TextDecoder().decode(archive.files.get('code/main.js'))
    expect(code).toContain('hello')
    expect(code).toContain('commands.bind')
    const handlers = new Map<string, (args: unknown, context: unknown) => unknown[]>()
    const sdk = {marker: 'sdk', commands: {bind: handlers.set.bind(handlers)}}
    const {activate} = (await import(`data:text/javascript;base64,${Buffer.from(code).toString('base64')}`)) as {
      activate: (instance: typeof sdk) => void
    }
    activate(sdk)
    const args = {track: 42}
    const context = {trigger: 'menu'}
    const result = handlers.get('hello')?.(args, context)
    expect(result).toEqual(['sdk', args, context])
    expect(result?.[1]).toBe(args)
    expect(result?.[2]).toBe(context)
  })

  it('warns when commands are discovered but the entry never imports the module', async () => {
    const root = await fixture({...base, 'src/commands/hello.ts': command, 'src/main.ts': importsNothing})
    const {logger, warnings} = captureWarnings()
    await runBuild(root, {customLogger: logger})

    expect(warnings.some(message => message.includes('virtual:bmplugin/commands'))).toBe(true)
  })

  it('does not warn when the plugin has no commands', async () => {
    const root = await fixture({...base, 'src/main.ts': importsNothing})
    const {logger, warnings} = captureWarnings()
    await runBuild(root, {customLogger: logger})

    expect(warnings.some(message => message.includes('virtual:bmplugin/commands'))).toBe(false)
  })

  it('fails when a view imports the commands module', async () => {
    const root = await fixture(viewsBase)
    await expect(runBuildApp(root)).rejects.toThrow(/only available in the client environment/)
  })

  it('types registerCommands for plugin sources through @bilimusic/vite-bmplugin/client', async () => {
    const packageRoot = fileURLToPath(new URL('..', import.meta.url))
    const folder = await mkdtemp(join(packageRoot, '.tmp-client-types-'))
    try {
      const source = [
        "import '@bilimusic/vite-bmplugin/client'",
        "import {registerCommands} from 'virtual:bmplugin/commands'",
        "import type {Sdk} from '@bilimusic/plugin-sdk'",
        'export const activate = (sdk: Sdk): void => registerCommands(sdk)',
        ''
      ].join('\n')
      const file = join(folder, 'main.ts')
      await writeFile(file, source, 'utf8')
      const program = ts.createProgram([join(packageRoot, 'client.d.ts'), file], {
        strict: true,
        noEmit: true,
        skipLibCheck: true,
        target: ts.ScriptTarget.ES2023,
        module: ts.ModuleKind.ESNext,
        moduleResolution: ts.ModuleResolutionKind.Bundler
      })
      const diagnostics = ts
        .getPreEmitDiagnostics(program)
        .map(diagnostic => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
      expect(diagnostics).toEqual([])
    } finally {
      await rm(folder, {recursive: true, force: true})
    }
  })
})
