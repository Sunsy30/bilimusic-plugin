import {parseArgs} from 'node:util'
import {fail} from './errors.js'

export interface CliArguments {
  target: string | undefined
  template: string | undefined
  name: string | undefined
  id: string | undefined
  platforms: readonly string[] | undefined
  packageManager: string | undefined
  minimal: boolean
  svelteAi: boolean | undefined
  install: boolean
  git: boolean
  force: boolean
  yes: boolean
  help: boolean
  version: boolean
}

export const USAGE = `Usage: create-bmplugin [directory] [options]

Options:
  -t, --template <name>       standard-preact (default), standard-js, standard-svelte, standard-vue,
                              svelte (custom default), vanilla-ts, react, vue, view-only or monorepo
      --minimal               only the view skeleton, a minimal entry and empty directories
      --svelte-ai             include the Svelte AI tooling in the svelte and monorepo templates (default: yes)
      --no-svelte-ai          skip the Svelte AI tooling
      --id <author.tool>      manifest id (default: derived from the package name)
      --name <package-name>   npm package name (default: directory name)
      --platforms <list>      comma-separated platforms (default: windows,macos,linux)
      --package-manager <pm>  pnpm, npm, yarn or bun (default: detected)
      --no-install            write files without installing dependencies
      --no-git                do not initialize a git repository
      --force                 write into a non-empty directory
  -y, --yes                   accept defaults; fail instead of prompting
  -h, --help                  show this help
  -v, --version               show the scaffold version
`

function booleanOption(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

function stringOption(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

export function parseCliArguments(argv: readonly string[]): CliArguments {
  let parsed: ReturnType<typeof parseArgs>
  try {
    parsed = parseArgs({
      args: [...argv],
      allowPositionals: true,
      allowNegative: true,
      options: {
        template: {type: 'string', short: 't'},
        minimal: {type: 'boolean', default: false},
        'svelte-ai': {type: 'boolean'},
        id: {type: 'string'},
        name: {type: 'string'},
        platforms: {type: 'string'},
        'package-manager': {type: 'string'},
        install: {type: 'boolean', default: true},
        git: {type: 'boolean', default: true},
        force: {type: 'boolean', default: false},
        yes: {type: 'boolean', short: 'y', default: false},
        help: {type: 'boolean', short: 'h', default: false},
        version: {type: 'boolean', short: 'v', default: false}
      }
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    fail(`${message}\n\n${USAGE}`)
  }
  if (parsed.positionals.length > 1) fail(`Expected one directory argument, received: ${parsed.positionals.join(' ')}`)
  const values = parsed.values as Record<string, unknown>
  const platforms = stringOption(values.platforms)
  return {
    target: parsed.positionals[0],
    template: stringOption(values.template),
    name: stringOption(values.name),
    id: stringOption(values.id),
    platforms:
      platforms === undefined
        ? undefined
        : platforms
            .split(',')
            .map(value => value.trim())
            .filter(Boolean),
    packageManager: stringOption(values['package-manager']),
    minimal: booleanOption(values.minimal, false),
    svelteAi: typeof values['svelte-ai'] === 'boolean' ? values['svelte-ai'] : undefined,
    install: booleanOption(values.install, true),
    git: booleanOption(values.git, true),
    force: booleanOption(values.force, false),
    yes: booleanOption(values.yes, false),
    help: booleanOption(values.help, false),
    version: booleanOption(values.version, false)
  }
}
