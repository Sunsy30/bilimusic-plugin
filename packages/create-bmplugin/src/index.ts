/* eslint-disable security/detect-non-literal-fs-filename -- the package manifest sits next to the built entry */
import {readFileSync} from 'node:fs'
import {relative} from 'node:path'
import {parseCliArguments, USAGE} from './args.js'
import {assertTargetWritable, generateProject} from './generate.js'
import {initGit, installDependencies} from './install.js'
import {resolveOptions} from './options.js'
import {createPrompt, nonInteractivePrompt, type ScaffoldPrompt} from './prompts.js'

/** Output sink used by {@link createBmplugin}; tests pass a recorder instead of the console. */
export interface ScaffoldIo {
  /** Writes an informational line. */
  log(message: string): void
  /** Writes an error line. */
  error(message: string): void
}

const consoleIo: ScaffoldIo = {
  log: message => console.log(message),
  error: message => console.error(message)
}

function scaffoldVersion(): string {
  const contents = readFileSync(new URL('../package.json', import.meta.url), 'utf8')
  const parsed = JSON.parse(contents) as {version?: unknown}
  return typeof parsed.version === 'string' ? parsed.version : '0.0.0'
}

function svelteAiGuide(): string {
  return [
    '',
    'Svelte AI tooling:',
    '  Claude Code: approve the project "svelte" MCP server when prompted; choosing',
    '  "Use this and all future MCP servers" keeps it enabled for later sessions.',
    '  Cursor / VS Code / Codex CLI / Copilot CLI: add `npx -y @sveltejs/mcp` as a',
    '  stdio server once; the exact steps are in README.md.',
    '  AGENTS.md, .claude/agents/ and .claude/skills load automatically where supported.'
  ].join('\n')
}

function nextSteps(directory: string, install: boolean, packageManager: string): string {
  const path = relative(process.cwd(), directory) || '.'
  const lines = ['', 'Next steps:', `  cd ${path}`]
  if (!install) lines.push(`  ${packageManager} install`)
  lines.push(`  ${packageManager} run dev`, `  ${packageManager} test`)
  return lines.join('\n')
}

/**
 * Scaffolds a BiliMusic plugin project. Shared by the bin and tests: parses
 * arguments, prompts for missing options, writes the project, and optionally
 * installs dependencies and initializes git.
 *
 * `--help` and `--version` print to `io` and return without touching the
 * filesystem. The active prompt is always closed, including when generation
 * fails.
 *
 * @param argv - Arguments after the executable name, for example `['my-plugin']`.
 * @param io - Output sink. Defaults to the console.
 * @param prompt - Prompt implementation. Defaults to a terminal prompt, or a
 * non-interactive one when `--yes` is passed.
 * @returns A promise that resolves after the project is generated.
 *
 * @example
 * ```sh
 * pnpm create bmplugin my-plugin --template=react --yes
 * ```
 *
 * @throws When the target directory is not writable or generation, dependency
 * installation, or git initialization fails.
 */
export async function createBmplugin(
  argv: readonly string[],
  io: ScaffoldIo = consoleIo,
  prompt?: ScaffoldPrompt
): Promise<void> {
  const parsed = parseCliArguments(argv)
  if (parsed.help) {
    io.log(USAGE)
    return
  }
  if (parsed.version) {
    io.log(scaffoldVersion())
    return
  }
  const activePrompt = prompt ?? (parsed.yes ? nonInteractivePrompt() : createPrompt())
  try {
    const options = await resolveOptions(parsed, activePrompt)
    await assertTargetWritable(options, activePrompt)
    const files = await generateProject(options)
    io.log(`Created ${String(files.length)} files in ${options.targetDir}`)
    if (options.install) {
      io.log(`Installing dependencies with ${options.packageManager}...`)
      await installDependencies(options)
    }
    if (options.git) await initGit(options.targetDir)
    io.log(nextSteps(options.targetDir, options.install, options.packageManager))
    if (options.svelteAi) io.log(svelteAiGuide())
  } finally {
    activePrompt.close()
  }
}
