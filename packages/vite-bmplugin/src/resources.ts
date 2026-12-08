import {copyFile, mkdir, readdir, readFile, rm, writeFile} from 'node:fs/promises'
import {dirname, extname, join, resolve} from 'node:path'
import {THEME_LIMITS, validThemeAsset} from '@bilimusic/plugin-sdk/theme'
import type {PluginManifest} from './contract.js'
import {fail} from './errors.js'
import type {DiscoveredContributions} from './manifest/discover.js'
import {MANIFEST_FILE, serializeManifest} from './manifest/write.js'

export interface ResourceRoots {
  views: string
  themes: string
  icons: string
  assets: string
}

export interface MaterializeInput {
  packageDir: string
  manifest: PluginManifest
  contributions: DiscoveredContributions
  roots: ResourceRoots
  manifestOnly: boolean
}

const DEFAULT_ROOTS = {
  views: 'src/views',
  themes: 'src/themes',
  icons: 'src/icons',
  assets: 'assets'
} as const

const CODE_EXTENSIONS = new Set(['.ts', '.tsx', '.jsx', '.js', '.mjs'])
const THEME_ASSET_KINDS = ['fonts', 'icons', 'backgrounds'] as const

export function resourceRoots(root: string, options: {views?: string; themes?: string; icons?: string}): ResourceRoots {
  return {
    views: resolve(root, options.views ?? DEFAULT_ROOTS.views),
    themes: resolve(root, options.themes ?? DEFAULT_ROOTS.themes),
    icons: resolve(root, options.icons ?? DEFAULT_ROOTS.icons),
    assets: resolve(root, DEFAULT_ROOTS.assets)
  }
}

function isCodeFile(name: string): boolean {
  return CODE_EXTENSIONS.has(extname(name).toLowerCase())
}

/** LICENSE / NOTICE files belong inside resource directories, never at the
 * package root. Views only contain built output, so they never receive them. */
function isLegalFile(name: string): boolean {
  const upper = name.toUpperCase()
  return upper.startsWith('LICENSE') || upper.startsWith('NOTICE')
}

function includeView(relativePath: string, name: string): boolean {
  return name !== 'index.html' && !isCodeFile(name) && !isLegalFile(name)
}

function includeThemesOrIcons(prefix: string, generated: ReadonlySet<string>) {
  return (relativePath: string, name: string): boolean =>
    !isCodeFile(name) && !generated.has(`${prefix}/${relativePath}`)
}

type Include = (relativePath: string, name: string) => boolean

async function copyTree(sourceRoot: string, targetRoot: string, relativeDir: string, include: Include): Promise<void> {
  const source = relativeDir === '' ? sourceRoot : join(sourceRoot, relativeDir)
  let entries
  try {
    entries = await readdir(source, {withFileTypes: true})
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
    throw error
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    const relativePath = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`
    await copyEntry(sourceRoot, targetRoot, relativePath, entry, include)
  }
}

async function copyEntry(
  sourceRoot: string,
  targetRoot: string,
  relativePath: string,
  entry: {isDirectory(): boolean; isFile(): boolean; name: string},
  include: Include
): Promise<void> {
  if (entry.isDirectory()) {
    await copyTree(sourceRoot, targetRoot, relativePath, include)
    return
  }
  if (!entry.isFile()) fail(`Unsupported resource entry: ${join(sourceRoot, relativePath)}`)
  if (!include(relativePath, entry.name)) return
  const target = join(targetRoot, relativePath)
  await mkdir(dirname(target), {recursive: true})
  await copyFile(join(sourceRoot, relativePath), target)
}

async function writeGeneratedDocuments(packageDir: string, contributions: DiscoveredContributions): Promise<void> {
  for (const theme of contributions.themes) {
    const json = `${JSON.stringify(theme.document)}\n`
    if (Buffer.byteLength(json, 'utf8') > THEME_LIMITS.document) {
      fail(`Theme ${theme.id} document must be at most ${THEME_LIMITS.document} bytes`)
    }
    const file = join(packageDir, 'themes', `${theme.id}.json`)
    await mkdir(dirname(file), {recursive: true})
    await writeFile(file, json, 'utf8')
  }
  for (const theme of contributions.iconThemes) {
    const file = join(packageDir, 'icons', `${theme.id}.json`)
    await mkdir(dirname(file), {recursive: true})
    await writeFile(file, `${JSON.stringify(theme.document)}\n`, 'utf8')
  }
}

async function readThemeAsset(packageDir: string, path: string): Promise<Uint8Array | undefined> {
  try {
    return new Uint8Array(await readFile(join(packageDir, path)))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

async function assertThemeAsset(
  packageDir: string,
  themeId: string,
  kind: (typeof THEME_ASSET_KINDS)[number],
  slot: string,
  path: string
): Promise<void> {
  const bytes = await readThemeAsset(packageDir, path)
  if (bytes === undefined) fail(`Theme ${themeId} references a missing asset: ${path}`)
  if (!validThemeAsset(kind, bytes)) {
    fail(`Theme ${themeId} ${kind}.${slot} is not a valid ${kind} asset: ${path}`)
  }
}

async function assertThemeAssets(packageDir: string, contributions: DiscoveredContributions): Promise<void> {
  for (const theme of contributions.themes) {
    for (const kind of THEME_ASSET_KINDS) {
      const slots = theme.document[kind]
      if (slots === undefined) continue
      for (const [slot, path] of Object.entries(slots)) {
        await assertThemeAsset(packageDir, theme.id, kind, slot, path)
      }
    }
  }
}

/**
 * Writes the package contents that Vite does not produce: the manifest for a
 * manifest-only plugin, generated theme/icon documents, and static resources.
 */
export async function materializePackage(input: MaterializeInput): Promise<void> {
  const {packageDir, manifest, contributions, roots, manifestOnly} = input
  if (manifestOnly) await rm(packageDir, {recursive: true, force: true})
  await mkdir(packageDir, {recursive: true})
  if (manifestOnly) await writeFile(join(packageDir, MANIFEST_FILE), serializeManifest(manifest), 'utf8')
  const generated = new Set([
    ...contributions.themes.map(theme => `themes/${theme.id}.json`),
    ...contributions.iconThemes.map(theme => `icons/${theme.id}.json`)
  ])
  await copyTree(roots.views, join(packageDir, 'views'), '', includeView)
  await copyTree(roots.themes, join(packageDir, 'themes'), '', includeThemesOrIcons('themes', generated))
  await copyTree(roots.icons, join(packageDir, 'icons'), '', includeThemesOrIcons('icons', generated))
  await copyTree(roots.assets, join(packageDir, 'assets'), '', () => true)
  await writeGeneratedDocuments(packageDir, contributions)
  await assertThemeAssets(packageDir, contributions)
}
