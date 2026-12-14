import {relative} from 'node:path'
import {INITIAL_VERSION} from './pins.js'
import type {ResolvedOptions} from './options.js'

function command(pm: string, script: string, args = ''): string {
  return `${pm} run ${script}${args}`
}

const NEEDS_QUOTES = /[\s&()'$`"!;]/u

function cdCommand(directory: string, cwd: string): string | undefined {
  const path = relative(cwd, directory) || '.'
  if (path === '.') return undefined
  const shown = NEEDS_QUOTES.test(path) ? `"${path}"` : path
  return `cd ${shown}`
}

function isStandard(template: ResolvedOptions['template']): boolean {
  return template.startsWith('standard-')
}

function hasExamples(options: ResolvedOptions): boolean {
  return !options.minimal && options.template !== 'view-only'
}

function demoSection(options: ResolvedOptions): string[] {
  if (isStandard(options.template)) {
    return [
      'To see the demo:',
      '  BiliMusic renders standard pages, so the Vite dev server cannot show this',
      '  view by itself. Build the package and install it in BiliMusic:',
      `    dist/plugin/production/${options.id}-${INITIAL_VERSION}.bmplugin`,
      '  Then open the plugin settings page or the "Example view" entry.'
    ]
  }
  if (options.template === 'monorepo') {
    return [
      'To see the demo:',
      '  The root dev command starts every example plugin. Open the URL Vite prints',
      '  for packages/example, then /src/views/home/ to see the example page.'
    ]
  }
  return [
    'To see the demo:',
    '  Open the Vite URL printed after the dev command, then /src/views/home/',
    '  (for example http://localhost:5173/src/views/home/). Edits hot-reload.'
  ]
}

function fit(commandText: string, description: string, width: number): string {
  const padding = ' '.repeat(Math.max(1, width - commandText.length))
  return `  ${commandText}${padding}${description}`
}

function usefulCommands(options: ResolvedOptions): string[] {
  const pm = options.packageManager
  const width = 26
  const lines = [
    'Useful commands:',
    fit(command(pm, 'test'), 'run the Vitest suite', width),
    fit(command(pm, 'typecheck'), 'check backend, views and Node tooling', width),
    fit(
      command(pm, 'build'),
      options.template === 'monorepo' ? 'build every plugin package' : 'build the .bmplugin package',
      width
    )
  ]
  if (options.template !== 'monorepo') {
    lines.push(fit(command(pm, 'plugin:publish'), 'publish when you are ready', width))
  }
  return lines
}

function tips(options: ResolvedOptions): string[] {
  const pm = options.packageManager
  const lines = ['Tips:']
  if (isStandard(options.template)) {
    lines.push(
      '  - src/views/home/ui.tsx is a standard page: it uses host components only and',
      '    runs inside BiliMusic, not in a browser.',
      '  - bmplugin.config.ts owns the plugin id, permissions and marketplace copy.'
    )
  } else if (options.template === 'monorepo') {
    lines.push(
      '  - Every package under packages/ with bmplugin.config.ts is discovered by',
      '    scripts/plugins.mjs; packages/shared/* are plain workspace packages.',
      '  - bmplugin.config.ts in each plugin owns its id, permissions and marketplace copy.'
    )
  } else {
    lines.push(
      hasExamples(options)
        ? '  - Edit src/views/home/ first; the example command, theme, icon theme and'
        : '  - Edit src/views/home/ first; add commands, themes and icons under the',
      hasExamples(options)
        ? '    settings files are discovered by file name. Delete what you do not need.'
        : '    conventional src/ directories when you need them.',
      '  - bmplugin.config.ts owns the plugin id, permissions and marketplace copy.'
    )
  }
  lines.push('  - Keep manifest.permissions in sync with the SDK calls you add.')
  lines.push(`  - Run ${command(pm, 'typecheck')} before ${command(pm, 'build')}.`)
  return lines
}

/**
 * Builds the post-scaffold message. The command order follows the path to a
 * visible demo first, then the checks and the production build. Standard pages
 * are rendered by the host, so they get a build-and-install path instead of a
 * browser URL.
 *
 * @param options - Resolved scaffold options.
 * @param cwd - Directory used to print a relative `cd`; defaults to the process cwd.
 * @returns A multi-line guide written through {@link ScaffoldIo.log}.
 */
export function completionMessage(options: ResolvedOptions, cwd = process.cwd()): string {
  const pm = options.packageManager
  const steps = ['Next steps:', '']
  const cd = cdCommand(options.targetDir, cwd)
  if (cd !== undefined) steps.push(`  ${cd}`)
  if (!options.install) steps.push(`  ${pm} install`)
  steps.push(`  ${command(pm, isStandard(options.template) ? 'build' : 'dev')}`)
  return ['', ...steps, '', ...demoSection(options), '', ...usefulCommands(options), '', ...tips(options)].join('\n')
}
