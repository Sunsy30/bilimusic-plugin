import {assertKnownKeys, expectEnum, expectLocalId, expectRecord, expectString, fail} from './validation.js'

/**
 * A view as returned by {@link defineView} from a `view.config.ts` module.
 * The adapter discovers these modules under the views root and merges them
 * into `manifest.contributes.views`.
 */
export interface ViewDefinition {
  /** Discriminator added by {@link defineView}. */
  kind: 'view'
  /**
   * View id. Defaults to the directory name that contains `view.config.ts`;
   * it must match `^[a-z][a-z0-9_-]{0,63}import {assertKnownKeys, expectEnum, expectLocalId, expectRecord, expectString, fail} from './validation.js'

. Set it explicitly for nested
   * directories to avoid duplicate ids across groups.
   * @default the directory name that contains `view.config.ts`
   */
  id?: string
  /**
   * Display title. Defaults to the `<title>` of the sibling `index.html`,
   * then to the id.
   * @default the `<title>` of the sibling `index.html`, then the id
   */
  title?: string
  /**
   * How the host presents the view.
   * @default 'page'
   */
  presentation?: 'page' | 'panel' | 'dialog'
  /** Not configurable: the entry is always `index.html` next to `view.config.ts`. */
  entry?: never
}

/** Author input accepted by {@link defineView}; `kind` is added by the helper. */
export type ViewInput = Omit<ViewDefinition, 'kind'>

/**
 * Defines a view for a `view.config.ts` default export. The adapter scans the
 * views root (default `src/views`) for these files and emits one
 * `manifest.contributes.views` entry per view, with the HTML entry fixed to
 * `views/<directory>/index.html`.
 *
 * @example
 * ```ts
 * import {defineView} from '@bilimusic/vite-bmplugin/view'
 *
 * export default defineView({id: 'now-playing', title: 'Now Playing', presentation: 'panel'})
 * ```
 *
 * @throws BmpluginError when the definition contains unknown keys, an invalid
 * id or title, an unsupported presentation, or an explicit `entry`.
 */
export function defineView<const Definition extends ViewInput>(
  definition: Definition
): Readonly<Definition & {kind: 'view'}> {
  const view = expectRecord(definition, 'view')
  assertKnownKeys(view, ['id', 'title', 'presentation', 'entry'], 'view')
  if ('entry' in view) fail('view.entry is fixed to index.html next to view.config.ts')
  if (view.id !== undefined) expectLocalId(view.id, 'view.id')
  if (view.title !== undefined) expectString(view.title, 'view.title', 160)
  if (view.presentation !== undefined)
    expectEnum(view.presentation, ['page', 'panel', 'dialog'] as const, 'view.presentation')
  return Object.freeze({kind: 'view', ...definition})
}
