/* eslint-disable security/detect-non-literal-fs-filename -- fixture directories are caller-provided by design */
import {readFile} from 'node:fs/promises'
import {join} from 'node:path'
import {PluginError} from '@bilimusic/plugin-sdk'
import {PLUGIN_PLATFORMS} from '@bilimusic/plugin-sdk/contract'
import type {PluginManifest} from '@bilimusic/plugin-sdk'
import {validateToolDescriptor, type MockToolDescriptor} from './mcp.js'
import {validatePermissionRequests} from './permissions.js'

const PLUGIN_ID = /^[a-z0-9-]{1,48}$/u

/** Files loaded from a plugin fixture directory. */
export interface PluginFixture {
  /** Directory the fixture was read from. */
  directory: string
  /** Parsed `manifest.json`. */
  manifest: PluginManifest
  /** Tool descriptors from the optional `tools.json`. */
  tools: MockToolDescriptor[]
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNotFound(error: unknown): boolean {
  return isRecord(error) && error.code === 'ENOENT'
}

function validateManifest(value: unknown): PluginManifest {
  if (!isRecord(value))
    throw new PluginError('invalid_argument', 'manifest.json must contain an object', {field: 'manifest'})
  const manifest = value as Partial<PluginManifest>
  if (manifest.format !== 'bmplugin/1') {
    throw new PluginError('invalid_argument', "manifest.format must be 'bmplugin/1'", {field: 'format'})
  }
  if (manifest.hostApiVersion !== 1 && manifest.hostApiVersion !== 2) {
    throw new PluginError('invalid_argument', 'manifest.hostApiVersion must be 1 or 2', {field: 'hostApiVersion'})
  }
  if (
    !Array.isArray(manifest.platforms) ||
    manifest.platforms.length === 0 ||
    manifest.platforms.some(platform => !PLUGIN_PLATFORMS.includes(platform))
  ) {
    throw new PluginError('invalid_argument', 'manifest.platforms must list supported platforms', {field: 'platforms'})
  }
  if (typeof manifest.id !== 'string' || !PLUGIN_ID.test(manifest.id)) {
    throw new PluginError('invalid_argument', 'manifest.id must be lowercase [a-z0-9-], at most 48 characters', {
      field: 'id'
    })
  }
  if (typeof manifest.version !== 'string' || manifest.version.length === 0) {
    throw new PluginError('invalid_argument', 'manifest.version must be a non-empty string', {field: 'version'})
  }
  if (manifest.entry !== null && typeof manifest.entry !== 'string') {
    throw new PluginError('invalid_argument', 'manifest.entry must be a string or null', {field: 'entry'})
  }
  if (typeof manifest.entry === 'string') {
    const segments = manifest.entry.split(/[\\/]/u)
    if (manifest.entry.startsWith('/') || segments.includes('..')) {
      throw new PluginError('invalid_argument', 'manifest.entry must stay inside the package', {field: 'entry'})
    }
  }
  if (manifest.permissions !== undefined && !Array.isArray(manifest.permissions)) {
    throw new PluginError('invalid_argument', 'manifest.permissions must be an array', {field: 'permissions'})
  }
  validatePermissionRequests(manifest.permissions ?? [])
  return manifest as PluginManifest
}

async function readTools(directory: string, pluginId: string): Promise<MockToolDescriptor[]> {
  let text: string
  try {
    text = await readFile(join(directory, 'tools.json'), 'utf8')
  } catch (error) {
    if (isNotFound(error)) return []
    throw error
  }
  const parsed: unknown = JSON.parse(text)
  if (!Array.isArray(parsed))
    throw new PluginError('invalid_argument', 'tools.json must contain an array', {field: 'tools'})
  const tools: MockToolDescriptor[] = []
  for (const candidate of parsed) {
    if (!isRecord(candidate)) {
      throw new PluginError('invalid_argument', 'tools.json entries must be objects', {field: 'tools'})
    }
    validateToolDescriptor(candidate as unknown as MockToolDescriptor, pluginId)
    tools.push(candidate as unknown as MockToolDescriptor)
  }
  return tools
}

/**
 * Loads a plugin fixture: `manifest.json` plus an optional `tools.json` array of
 * MCP tool descriptors. Paths are validated so a fixture cannot reach outside
 * its directory.
 *
 * @param directory - Fixture directory.
 * @returns Parsed manifest and tool descriptors.
 */
export async function loadPluginFixture(directory: string): Promise<PluginFixture> {
  const manifest = validateManifest(
    JSON.parse(await readFile(join(directory, 'manifest.json'), 'utf8')) as Partial<PluginManifest>
  )
  return {directory, manifest, tools: await readTools(directory, manifest.id)}
}
