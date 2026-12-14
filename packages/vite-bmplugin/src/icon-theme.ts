import {
  assertKnownKeys,
  expectArray,
  expectEnum,
  expectInteger,
  expectRecord,
  expectString,
  fail
} from './validation.js'

/**
 * Drawing defaults applied to every icon path in an icon theme. Authors can
 * override individual paths by drawing them with explicit SVG attributes.
 */
export interface IconThemeDefaults {
  /** SVG view box shared by all icons. */
  viewBox?: string
  /** Whether paths are filled or stroked. */
  mode?: 'fill' | 'stroke'
  /** Stroke width in view-box units; only meaningful when `mode` is `stroke`. */
  strokeWidth?: number
  /** Stroke cap style; only meaningful when `mode` is `stroke`. */
  strokeLinecap?: 'butt' | 'round' | 'square'
  /** Stroke join style; only meaningful when `mode` is `stroke`. */
  strokeLinejoin?: 'miter' | 'round' | 'bevel'
}

/**
 * A vector icon theme document. Slot names map to one or more SVG path
 * definitions; the adapter validates the slots and the document size before
 * emitting `icons/<id>.json`.
 */
export interface IconThemeDocument {
  /**
   * Document format.
   * @default 'vector-v1'
   */
  format?: 'vector-v1'
  /** Drawing defaults shared by all icons. */
  defaults?: IconThemeDefaults
  /**
   * Icon slot name to SVG path data. Names must start with a lowercase letter
   * and contain only lowercase letters, digits, and hyphens; every slot needs
   * at least one path.
   */
  icons: Readonly<Record<string, readonly string[]>>
}

/**
 * Author input for {@link defineIconTheme}: an icon document plus the title
 * shown in the settings UI.
 */
export interface IconThemeInput extends IconThemeDocument {
  /** Display title; stored in the manifest and removed from the icon JSON. */
  title: string
}

/** An icon theme as returned by {@link defineIconTheme}. */
export interface IconThemeDefinition extends IconThemeInput {
  /** Discriminator added by {@link defineIconTheme}. */
  kind: 'icon-theme'
}

/** Maximum serialized size of an icon theme document, in bytes (256 KiB). */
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

/**
 * Validates and normalizes an icon theme document. The result always records
 * `format: 'vector-v1'`, checked slot names and path data, and is rejected
 * when the serialized document exceeds {@link ICON_THEME_LIMIT}.
 *
 * @param value - Untrusted document, usually a `defineIconTheme` input.
 * @param label - Path shown in error messages. Defaults to `icon theme`.
 * @returns A frozen-size-checked document with normalized defaults.
 * @throws BmpluginError when the document is malformed, has an invalid slot,
 * or exceeds the size limit.
 */
export function validateIconThemeDocument(value: unknown, label = 'icon theme'): IconThemeDocument {
  const theme = expectRecord(value, label)
  assertKnownKeys(theme, ['format', 'defaults', 'icons'], label)
  if (theme.format !== undefined) expectEnum(theme.format, ['vector-v1'] as const, `${label}.format`)
  const document: IconThemeDocument = {format: 'vector-v1', icons: {}}
  if (theme.defaults !== undefined) document.defaults = normalizeDefaults(theme.defaults, `${label}.defaults`)
  document.icons = normalizeIcons(theme.icons, `${label}.icons`)
  const size = Buffer.byteLength(JSON.stringify(document), 'utf8')
  if (size > ICON_THEME_LIMIT) fail(`${label} document must be at most ${ICON_THEME_LIMIT} bytes`)
  return document
}

/**
 * Defines an icon theme for a `src/icons/<id>.ts` default export. The adapter
 * validates the document, emits `icons/<id>.json`, and records
 * `{id, title, entry}` in `manifest.contributes.iconThemes`. The id comes from
 * the file name and the title is removed from the JSON. An explicit icon theme
 * with the same id in `manifest.contributes.iconThemes` replaces this entry.
 *
 * @example
 * ```ts
 * export default defineIconTheme({
 *   title: 'Atom Material',
 *   defaults: {viewBox: '0 0 24 24', mode: 'fill'},
 *   icons: {play: ['M8 5v14l11-7Z'], pause: ['M9 5v14M15 5v14']}
 * })
 * ```
 *
 * @throws BmpluginError when the document fails validation or contains unknown
 * keys.
 */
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
