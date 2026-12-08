import type {ThemeDocument} from '@bilimusic/plugin-sdk/theme'
import {validateThemeDocument} from '@bilimusic/plugin-sdk/theme'
import {assertKnownKeys, expectRecord, expectString} from './validation.js'

export type ThemeInput = ThemeDocument & {title: string}

export interface ThemeDefinition extends ThemeInput {
  kind: 'theme'
}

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
