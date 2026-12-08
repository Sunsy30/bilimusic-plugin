import {parseArgs} from 'node:util'
import {fail} from '../errors.js'
import type {PublishProjectOptions} from './publish.js'
import {publishProject} from './publish.js'

const usage = `Usage: vite-bmplugin publish [dir] [options]

Publish an existing .bmplugin archive to the plugin registry.

Options:
  -C, --project <dir>       Project directory (defaults to the positional dir or cwd)
      --archive <file>      Archive to publish (defaults to dist/plugin/production/*.bmplugin)
      --dry-run             Resolve metadata and merge locally without opening a PR
      --registry-dir <dir>  Local registry checkout used by --dry-run
      --release-url <url>   Existing GitHub Release asset URL
      --repo <owner/name>   Registry repository
      --release-repo <name> Repository that hosts the Release (defaults to git origin)
      --tag <tag>           Release tag (defaults to plugin-<id>-v<version>)
  -h, --help                Show this help
`

function stringValue(values: Record<string, unknown>, key: string): string | undefined {
  const value = values[key]
  return value === undefined ? undefined : (value as string)
}

export async function runPublishCommand(argv: readonly string[]): Promise<void> {
  const {values, positionals} = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      project: {type: 'string', short: 'C'},
      archive: {type: 'string'},
      'dry-run': {type: 'boolean'},
      'registry-dir': {type: 'string'},
      'release-url': {type: 'string'},
      repo: {type: 'string'},
      'release-repo': {type: 'string'},
      tag: {type: 'string'},
      help: {type: 'boolean', short: 'h'}
    }
  })
  if (values.help === true) {
    process.stdout.write(usage)
    return
  }
  const command = positionals.shift()
  if (command !== 'publish') fail('Usage: vite-bmplugin publish [dir] [options]')
  const project = stringValue(values, 'project') ?? positionals.shift() ?? process.cwd()
  if (positionals.length > 0) fail(`Unexpected argument: ${positionals[0] as string}`)
  const archive = stringValue(values, 'archive')
  const registryDir = stringValue(values, 'registry-dir')
  const releaseUrl = stringValue(values, 'release-url')
  const repo = stringValue(values, 'repo')
  const releaseRepo = stringValue(values, 'release-repo')
  const tag = stringValue(values, 'tag')
  const options: PublishProjectOptions = {
    projectDir: project,
    ...(archive === undefined ? {} : {archive}),
    ...(values['dry-run'] === true ? {dryRun: true} : {}),
    ...(registryDir === undefined ? {} : {registryDir}),
    ...(releaseUrl === undefined ? {} : {releaseUrl}),
    ...(repo === undefined ? {} : {repo}),
    ...(releaseRepo === undefined ? {} : {releaseRepo}),
    ...(tag === undefined ? {} : {tag})
  }
  await publishProject(options)
}
