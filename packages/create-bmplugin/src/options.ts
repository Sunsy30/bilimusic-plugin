import {execFileSync} from 'node:child_process'
import {basename, resolve} from 'node:path'
import {PLUGIN_PLATFORMS} from '@bilimusic/plugin-tools/core'
import type {CliArguments} from './args.js'
import {fail} from './errors.js'
import {defaultPluginId, sanitizePackageName, validatePackageName, validatePluginId} from './names.js'
import {DEFAULT_PLATFORMS, PACKAGE_MANAGERS, TOOLCHAIN_PINS, type PackageManager} from './pins.js'
import type {ScaffoldPrompt} from './prompts.js'
import {TEMPLATES, isTemplateName, templateNames, type TemplateName} from './templates.js'

export interface ResolvedOptions {
  targetDir: string
  template: TemplateName
  name: string
  id: string
  platforms: readonly string[]
  packageManager: PackageManager
  packageManagerField: string | undefined
  minimal: boolean
  svelteAi: boolean
  install: boolean
  git: boolean
  force: boolean
}

function detectPackageManager(): PackageManager {
  const agent = process.env.npm_config_user_agent ?? ''
  const name = agent.split('/')[0] ?? ''
  return PACKAGE_MANAGERS.includes(name as PackageManager) ? (name as PackageManager) : 'pnpm'
}

function packageManagerField(manager: PackageManager): string | undefined {
  if (manager === 'pnpm') return TOOLCHAIN_PINS.packageManager
  try {
    const version = execFileSync(manager, ['--version'], {
      encoding: 'utf8',
      shell: process.platform === 'win32'
    }).trim()
    return version.length === 0 ? undefined : `${manager}@${version}`
  } catch {
    return undefined
  }
}

function validatePlatforms(requested: readonly string[]): readonly string[] {
  const allowed = new Set<string>(PLUGIN_PLATFORMS)
  const platforms: string[] = []
  for (const platform of requested) {
    if (!allowed.has(platform)) fail(`Unknown platform "${platform}"; expected one of ${PLUGIN_PLATFORMS.join(', ')}`)
    if (!platforms.includes(platform)) platforms.push(platform)
  }
  if (platforms.length === 0) fail('At least one platform is required')
  return platforms
}

async function resolveTemplate(parsed: CliArguments, prompt: ScaffoldPrompt): Promise<string> {
  if (parsed.template !== undefined) return Promise.resolve(parsed.template)
  const mode = await prompt.select(
    'Select a page type',
    [
      {value: 'standard', label: 'Standard page (host components)'},
      {value: 'custom', label: 'Custom page (HTML)'}
    ],
    'standard'
  )
  return prompt.select(
    'Select a template',
    TEMPLATES.filter(t => t.name.startsWith('standard-') === (mode === 'standard')).map(template => ({
      value: template.name,
      label: `${template.name} - ${template.description}`
    })),
    mode === 'standard' ? 'standard-preact' : 'svelte'
  )
}

function resolveTarget(parsed: CliArguments, prompt: ScaffoldPrompt): Promise<string> {
  if (parsed.target !== undefined) return Promise.resolve(parsed.target)
  return prompt.text('Project directory', 'my-plugin')
}

function resolveSvelteAi(parsed: CliArguments, template: string, prompt: ScaffoldPrompt): Promise<boolean> {
  if (template !== 'svelte' && template !== 'monorepo') return Promise.resolve(false)
  if (parsed.svelteAi !== undefined) return Promise.resolve(parsed.svelteAi)
  if (!prompt.interactive) return Promise.resolve(true)
  return prompt.confirm('Include the Svelte AI tooling (MCP server, AGENTS.md, skills and subagent)?', true)
}

export async function resolveOptions(parsed: CliArguments, prompt: ScaffoldPrompt): Promise<ResolvedOptions> {
  const target = await resolveTarget(parsed, prompt)
  const targetDir = resolve(process.cwd(), target)
  const template = await resolveTemplate(parsed, prompt)
  if (!isTemplateName(template)) fail(`Unknown template "${template}"; expected one of ${templateNames.join(', ')}`)
  const name =
    parsed.name !== undefined
      ? validatePackageName(parsed.name)
      : validatePackageName(sanitizePackageName(basename(targetDir)))
  const id = parsed.id !== undefined ? validatePluginId(parsed.id) : defaultPluginId(name)
  const platforms = validatePlatforms(parsed.platforms ?? DEFAULT_PLATFORMS)
  const svelteAi = await resolveSvelteAi(parsed, template, prompt)
  const packageManager = parsed.packageManager ?? detectPackageManager()
  if (!PACKAGE_MANAGERS.includes(packageManager as PackageManager)) {
    fail(`Unknown package manager "${packageManager}"; expected one of ${PACKAGE_MANAGERS.join(', ')}`)
  }
  if (template === 'monorepo' && packageManager !== 'pnpm') {
    fail('The monorepo template uses pnpm workspaces and the pnpm --filter protocol; pass --package-manager pnpm')
  }
  if (template === 'monorepo' && parsed.minimal) {
    fail('The monorepo template always generates a complete example plugin; --minimal is not supported')
  }
  return {
    targetDir,
    template,
    name,
    id,
    platforms,
    packageManager: packageManager as PackageManager,
    packageManagerField: packageManagerField(packageManager as PackageManager),
    minimal: parsed.minimal,
    svelteAi,
    install: parsed.install,
    git: parsed.git,
    force: parsed.force
  }
}
