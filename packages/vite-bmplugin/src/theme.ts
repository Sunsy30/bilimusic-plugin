import type {ThemeDocument} from '@bilimusic/plugin-sdk/theme'
import {validateThemeDocument} from '@bilimusic/plugin-sdk/theme'
import {assertKnownKeys, expectRecord, expectString} from './validation.js'

/**
 * Author input for {@link defineTheme}: a theme document plus the title shown
 * in the settings UI. The title is also stored in the generated manifest
 * contribution and removed from the emitted theme JSON.
 */
export type ThemeInput = ThemeDocument & {
  /** Display title shown in the settings UI. */
  title: string
}

/** A theme as returned by {@link defineTheme}. */
export interface ThemeDefinition extends ThemeInput {
  /** Discriminator added by {@link defineTheme}. */
  kind: 'theme'
}

/**
 * Defines a color theme for a `src/themes/<id>.ts` default export. The adapter
 * validates the document, emits `themes/<id>.json`, and records
 * `{id, title, entry}` in `manifest.contributes.themes`. The id comes from the
 * file name and the title is removed from the JSON. An explicit theme with the
 * same id in `manifest.contributes.themes` replaces the generated entry.
 *
 * @example
 * ```ts
 * export default defineTheme({
 *   title: 'Lantern',
 *   light: {background: '#fff6e8', surface: '#fffaf2'},
 *   dark: {background: '#20160f', surface: '#291d15'}
 * })
 * ```
 *
 * @throws BmpluginError when the document fails theme validation or contains
 * unknown keys.
 * @see {@link https://github.com/Sunsy30/bilimusic-plugin/blob/main/packages/vite-bmplugin/README.md | Adapter README}
 */
export function defineTheme<const Definition extends ThemeInput>(
  definition: Definition
): Readonly<Definition & {kind: 'theme'}> {
  const theme = expectRecord(definition, 'theme')
  assertKnownKeys(theme, ['title', 'light', 'dark', 'fonts', 'icons', 'backgrounds'], 'theme')
  const title = expectString(theme.title, 'theme.title', 160)
  const document = {
    light: theme.light,
    dark: theme.dark,
    fonts: theme.fonts,
    icons: theme.icons,
    backgrounds: theme.backgrounds
  }
  validateThemeDocument(document)
  return Object.freeze({kind: 'theme', title, ...document}) as Readonly<Definition & {kind: 'theme'}>
}
