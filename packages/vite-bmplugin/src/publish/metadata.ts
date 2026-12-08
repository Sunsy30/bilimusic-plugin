import {isIP} from 'node:net'
import type {MarketplaceMetadata, PluginCategory} from '../config.js'
import {PLUGIN_CATEGORIES} from '../config.js'
import {fail} from '../errors.js'
import {expectArray, expectString, isRecord} from '../validation.js'

export const MARKETPLACE_LIMITS = Object.freeze({
  name: 120,
  description: 1000,
  keywords: 20,
  keyword: 80,
  urlBytes: 400
})

export interface ResolvedMarketplaceMetadata {
  name: string
  description: string
  category: PluginCategory
  keywords: string[]
  repository: string
  supportUrl: string
}

const shorthandHosts: Readonly<Record<string, string>> = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'bitbucket.org'
}

function packageRecord(value: unknown): Record<string, unknown> {
  if (!isRecord(value)) fail('package.json must be an object')
  return value
}

function sourceString(value: unknown, label: string, max: number): string {
  return expectString(value, label, max)
}

/** Validate a final registry URL. Values are not rewritten here. */
export function validateHttps(value: string, label: string): string {
  if (/\s|\\/u.test(value)) fail(`${label} must be an HTTPS URL without whitespace`)
  if (Buffer.byteLength(value, 'utf8') > MARKETPLACE_LIMITS.urlBytes)
    fail(`${label} must be at most ${MARKETPLACE_LIMITS.urlBytes} bytes`)
  let url: URL
  try {
    url = new URL(value)
  } catch {
    fail(`${label} must be an absolute HTTPS URL`)
  }
  if (url.protocol !== 'https:') fail(`${label} must use https://`)
  if (url.username !== '' || url.password !== '' || url.port !== '' || url.hash !== '')
    fail(`${label} must not contain credentials, a port or a fragment`)
  const host = url.hostname.replace(/^\[|\]$/gu, '').toLowerCase()
  if (
    isIP(host) !== 0 ||
    host === 'localhost' ||
    !host.includes('.') ||
    host.endsWith('.localhost') ||
    /\.(?:local|internal)$/u.test(host)
  )
    fail(`${label} must point at a public host name, not an IP, localhost or an internal domain`)
  return value
}

function stripTrailingPath(url: URL): void {
  let end = url.pathname.length
  while (end > 0 && url.pathname.charAt(end - 1) === '/') end -= 1
  let path = url.pathname.slice(0, end)
  if (path.endsWith('.git')) path = path.slice(0, -'.git'.length)
  url.pathname = path
}

function scpParts(value: string): {host: string; path: string} | undefined {
  const colon = value.indexOf(':')
  if (colon <= 0) return undefined
  const before = value.slice(0, colon)
  const host = before.slice(before.lastIndexOf('@') + 1)
  const path = value.slice(colon + 1)
  if (host.length === 0 || path.length === 0) return undefined
  if (host.includes('/') || host.includes('\\') || /\s/u.test(host)) return undefined
  if (path.includes('\\') || /\s/u.test(path)) return undefined
  return {host, path}
}

function inferredRepository(raw: string, directory: string | undefined, label: string): string {
  if (/\s|\\/u.test(raw)) fail(`${label} must not contain whitespace or backslashes`)
  let value = raw.startsWith('git+') ? raw.slice('git+'.length) : raw
  const shorthand = /^(github|gitlab|bitbucket):(.+)$/u.exec(value)
  if (shorthand) value = `https://${shorthandHosts[shorthand[1] as string]}/${shorthand[2] as string}`
  const scp = scpParts(value)
  let url: URL
  if (value.includes('://')) {
    try {
      url = new URL(value)
    } catch {
      fail(`${label} is not a valid repository URL`)
    }
    if (url.protocol === 'ssh:' || url.protocol === 'git:') {
      url = new URL(`https://${url.hostname}${url.pathname}${url.search}`)
    } else if (url.protocol !== 'https:') {
      fail(`${label} must resolve to https://`)
    }
  } else if (scp) {
    url = new URL(`https://${scp.host}/${scp.path}`)
  } else {
    fail(`${label} is ambiguous; use a full repository URL such as https://github.com/owner/repo`)
  }
  url.hash = ''
  stripTrailingPath(url)
  if (directory !== undefined) appendDirectory(url, directory, label)
  return validateHttps(url.href, label)
}

function appendDirectory(url: URL, directory: string, label: string): void {
  if (url.hostname !== 'github.com')
    fail(`${label}.directory is only supported for github.com; set marketplace.repository explicitly`)
  const segments = directory
    .replaceAll('\\', '/')
    .split('/')
    .filter(segment => segment !== '' && segment !== '.')
  if (segments.length === 0 || segments.includes('..')) fail(`${label}.directory must be a relative directory`)
  url.pathname = `${url.pathname}/tree/HEAD/${segments.map(segment => encodeURIComponent(segment)).join('/')}`
}

function inferredSupport(raw: string, label: string): string {
  if (/\s|\\/u.test(raw)) fail(`${label} must not contain whitespace or backslashes`)
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    fail(`${label} must be an absolute HTTPS URL`)
  }
  if (url.protocol !== 'https:') fail(`${label} must use https://`)
  url.hash = ''
  stripTrailingPath(url)
  return validateHttps(url.href, label)
}

function repositorySource(packageJson: Record<string, unknown>): {url: string; directory?: string} | undefined {
  const value = packageJson.repository
  if (value === undefined) return undefined
  if (typeof value === 'string') return {url: value}
  if (!isRecord(value)) fail('package.json.repository must be a string or an object with a url')
  const url = value.url
  if (typeof url !== 'string') fail('package.json.repository.url must be a string')
  const directory = value.directory
  if (directory !== undefined && typeof directory !== 'string')
    fail('package.json.repository.directory must be a string')
  return directory === undefined ? {url} : {url, directory}
}

function bugsSource(packageJson: Record<string, unknown>): string | undefined {
  const value = packageJson.bugs
  if (value === undefined) return undefined
  if (typeof value === 'string') return value
  if (!isRecord(value) || typeof value.url !== 'string')
    fail('package.json.bugs must be a string or an object with a url')
  return value.url
}

function resolveRepository(packageJson: Record<string, unknown>, explicit: unknown): string {
  if (explicit !== undefined)
    return validateHttps(
      sourceString(explicit, 'marketplace.repository', MARKETPLACE_LIMITS.urlBytes),
      'marketplace.repository'
    )
  const source = repositorySource(packageJson)
  if (source === undefined)
    fail('Cannot resolve marketplace.repository: set marketplace.repository or package.json.repository')
  return inferredRepository(source.url, source.directory, 'package.json.repository')
}

function repositoryRoot(repository: string): string {
  return repository.replace(/\/tree\/HEAD\/.*$/u, '')
}

function resolveSupportUrl(packageJson: Record<string, unknown>, repository: string, explicit: unknown): string {
  if (explicit !== undefined)
    return validateHttps(
      sourceString(explicit, 'marketplace.supportUrl', MARKETPLACE_LIMITS.urlBytes),
      'marketplace.supportUrl'
    )
  const root = repositoryRoot(repository)
  const bugs = bugsSource(packageJson)
  if (bugs !== undefined) {
    const normalized = inferredSupport(bugs, 'package.json.bugs')
    if (normalized !== root) return normalized
  }
  const homepage = packageJson.homepage
  if (homepage === undefined)
    fail(
      'Cannot resolve marketplace.supportUrl: set marketplace.supportUrl, package.json.bugs or package.json.homepage'
    )
  const normalized = inferredSupport(
    sourceString(homepage, 'package.json.homepage', MARKETPLACE_LIMITS.urlBytes),
    'package.json.homepage'
  )
  if (normalized === root)
    fail('Cannot resolve marketplace.supportUrl: package.json.homepage points at the repository; set an issue URL')
  return normalized
}

function resolveKeywords(packageJson: Record<string, unknown>, explicit: unknown): string[] {
  const value = explicit === undefined ? packageJson.keywords : explicit
  if (value === undefined) return []
  const keywords = expectArray(value, explicit === undefined ? 'package.json.keywords' : 'marketplace.keywords')
  if (keywords.length > MARKETPLACE_LIMITS.keywords)
    fail(`marketplace keywords supports at most ${MARKETPLACE_LIMITS.keywords} entries`)
  return keywords.map((item, index) => expectString(item, `marketplace keywords[${index}]`, MARKETPLACE_LIMITS.keyword))
}

function resolveCategory(marketplace: Partial<MarketplaceMetadata>): PluginCategory {
  if (marketplace.category === undefined)
    fail(`marketplace.category is required; set one of: ${PLUGIN_CATEGORIES.join(', ')}`)
  if (!PLUGIN_CATEGORIES.includes(marketplace.category))
    fail(`marketplace.category must be one of: ${PLUGIN_CATEGORIES.join(', ')}`)
  return marketplace.category
}

/**
 * Resolve `marketplace` for publishing.
 *
 * Priority is config value -> package.json -> error. Only `keywords` may be
 * absent in both places, where it resolves to an empty array. This runs only
 * from `vite-bmplugin publish`, so build bytes never depend on package.json
 * metadata beyond the manifest fields.
 */
export function resolveMarketplaceMetadata(
  marketplace: Partial<MarketplaceMetadata> | undefined,
  packageJsonValue: unknown
): ResolvedMarketplaceMetadata {
  if (marketplace === undefined)
    fail('bmplugin.config.ts must declare marketplace (at least category) before publishing')
  const packageJson = packageRecord(packageJsonValue)
  const name = sourceString(
    marketplace.name ?? packageJson.name,
    'marketplace.name / package.json.name',
    MARKETPLACE_LIMITS.name
  )
  const description = sourceString(
    marketplace.description ?? packageJson.description,
    'marketplace.description / package.json.description',
    MARKETPLACE_LIMITS.description
  )
  const category = resolveCategory(marketplace)
  const keywords = resolveKeywords(packageJson, marketplace.keywords)
  const repository = resolveRepository(packageJson, marketplace.repository)
  const supportUrl = resolveSupportUrl(packageJson, repository, marketplace.supportUrl)
  return {name, description, category, keywords, repository, supportUrl}
}
