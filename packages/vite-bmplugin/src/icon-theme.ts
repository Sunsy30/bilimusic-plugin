import {
  assertKnownKeys,
  expectArray,
  expectEnum,
  expectInteger,
  expectRecord,
  expectString,
  fail
} from './validation.js'

export interface IconThemeDefaults {
  viewBox?: string
  mode?: 'fill' | 'stroke'
  strokeWidth?: number
  strokeLinecap?: 'butt' | 'round' | 'square'
  strokeLinejoin?: 'miter' | 'round' | 'bevel'
}

export interface IconThemeDocument {
  format?: 'vector-v1'
  defaults?: IconThemeDefaults
  icons: Readonly<Record<string, readonly string[]>>
}

export interface IconThemeInput extends IconThemeDocument {
  title: string
}

export interface IconThemeDefinition extends IconThemeInput {
  kind: 'icon-theme'
}

export const ICON_THEME_LIMIT = 256 * 1024
const slotNameChars = /^[a-z0-9-]+$/
const pathData = /^[MmLlHhVvCcSsQqTtAaZz0-9.,\s+-]+$/

function isSlotName(name: string): boolean {
  if (name.length === 0 || name.length > 64) return false
  const first = name.charAt(0)
  if (first < 'a' || first > 'z') return false
  return slotNameChars.test(name) && name.split('-').every(part => part.length > 0)
}

function normalizeDefaults(value: unknown, label: string): IconThemeDefaults {
  const defaults = expectRecord(value, label)
  assertKnownKeys(defaults, ['viewBox', 'mode', 'strokeWidth', 'strokeLinecap', 'strokeLinejoin'], label)
  const normalized: IconThemeDefaults = {}
  if (defaults.viewBox !== undefined) normalized.viewBox = expectString(defaults.viewBox, `${label}.viewBox`, 128)
  if (defaults.mode !== undefined)
    normalized.mode = expectEnum(defaults.mode, ['fill', 'stroke'] as const, `${label}.mode`)
  if (defaults.strokeWidth !== undefined)
    normalized.strokeWidth = expectInteger(defaults.strokeWidth, `${label}.strokeWidth`)
  if (defaults.strokeLinecap !== undefined) {
    normalized.strokeLinecap = expectEnum(
      defaults.strokeLinecap,
      ['butt', 'round', 'square'] as const,
      `${label}.strokeLinecap`
    )
  }
  if (defaults.strokeLinejoin !== undefined) {
    normalized.strokeLinejoin = expectEnum(
      defaults.strokeLinejoin,
      ['miter', 'round', 'bevel'] as const,
      `${label}.strokeLinejoin`
    )
  }
  return normalized
}

function normalizeIcons(value: unknown, label: string): Record<string, string[]> {
  const icons = expectRecord(value, label)
  const normalized: Record<string, string[]> = {}
  for (const [name, paths] of Object.entries(icons)) {
    if (!isSlotName(name)) fail(`${label}.${name} is not a valid icon slot name`)
    const list = expectArray(paths, `${label}.${name}`).map((path, index) =>
      expectString(path, `${label}.${name}[${index}]`, 8192)
    )
    if (list.length === 0) fail(`${label}.${name} must contain at least one path`)
    for (const path of list) if (!pathData.test(path)) fail(`${label}.${name} contains unsupported SVG path data`)
    normalized[name] = list
  }
  if (Object.keys(normalized).length === 0) fail(`${label} must define at least one icon`)
  return normalized
}

export function validateIconThemeDocument(value: unknown, label = 'icon theme'): IconThemeDocument {
  const theme = expectRecord(value, label)
  assertKnownKeys(theme, ['format', 'defaults', 'icons'], label)
  const document: IconThemeDocument = {icons: {}}
  if (theme.format !== undefined) {
    expectEnum(theme.format, ['vector-v1'] as const, `${label}.format`)
    document.format = 'vector-v1'
  }
  if (theme.defaults !== undefined) document.defaults = normalizeDefaults(theme.defaults, `${label}.defaults`)
  document.icons = normalizeIcons(theme.icons, `${label}.icons`)
  const size = Buffer.byteLength(JSON.stringify(document), 'utf8')
  if (size > ICON_THEME_LIMIT) fail(`${label} document must be at most ${ICON_THEME_LIMIT} bytes`)
  return document
}

export function defineIconTheme<const Definition extends IconThemeInput>(
  definition: Definition
): Readonly<Definition & {kind: 'icon-theme'}> {
  const theme = expectRecord(definition, 'icon theme')
  assertKnownKeys(theme, ['title', 'format', 'defaults', 'icons'], 'icon theme')
  const title = expectString(theme.title, 'icon theme.title', 160)
  const document = validateIconThemeDocument(
    {format: theme.format, defaults: theme.defaults, icons: theme.icons},
    'icon theme'
  )
  return Object.freeze({kind: 'icon-theme', title, ...document}) as Readonly<Definition & {kind: 'icon-theme'}>
}
