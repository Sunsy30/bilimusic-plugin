import {normalizeStandardComponents} from './standard/components.js'
import {assertKnownKeys, expectEnum, expectLocalId, expectRecord, expectString, fail} from './validation.js'

/**
 * A host component imported from `@bilimusic/plugin-ui/preact`, or its canonical
 * name. The type is structural so this entry point does not require `preact`
 * types to be installed for webview-only plugins.
 */
export type StandardComponent = string | ((props: never) => unknown) | (new (props: never) => unknown)

/**
 * How a standard view declares its host components:
 * - `true` (also the default when omitted): auto-discover host components
 *   imported and used by the UI modules.
 * - `false`: do not declare or auto-register host components.
 * - an array: use exactly these host components; no auto-discovery.
 */
export type StandardComponentsInput = boolean | readonly StandardComponent[]

/** A host icon reference accepted by a view declaration. */
export interface ViewIconReference {
  /** Whether the icon comes from the host or this plugin. */
  kind: 'host' | 'plugin'
  /** Icon id within the chosen source. */
  id: string
}

/** Props passed to a standard view component. */
export interface ViewProps<T> {
  /** State passed by the host. */
  state: T
}

/** A Preact component that receives the view state. */
export type ViewComponent<T> = ((props: ViewProps<T>) => unknown) | (new (props: ViewProps<T>) => unknown)

/** Fields shared by webview and standard view declarations. */
interface ViewCommon {
  /**
   * View id. Precedence: this value, then `defineStandardView().id`, then the
   * view directory (or flat module) name.
   */
  id?: string
  /**
   * Display title. Precedence: this value, then `defineStandardView().title`,
   * then the sibling `index.html` `<title>` for webviews, then the id.
   */
  title?: string
  /** How the host presents the view. */
  presentation?: 'page' | 'panel' | 'dialog'
  /** Placeholder shown while the view loads. */
  skeleton?: 'list' | 'detail' | 'grid'
  /** View icon. */
  icon?: ViewIconReference
}

/** Author input accepted by {@link defineView} from `view.config.ts`. */
export interface ViewConfigInput extends ViewCommon {
  /** Renderer. Defaults to `'standard'`. */
  renderer?: 'standard' | 'webview'
  /** Host registration slot for standard views. Defaults to the id. */
  registration?: string
  /**
   * Host components used by a standard view. `true` (default) auto-discovers
   * used host components; `false` declares none; an array declares exactly
   * those components. Arrays from this config and the `ui.*` module are
   * unioned, and an array or `false` on either side disables auto-discovery.
   */
  components?: StandardComponentsInput
  /** Webview shown when the host cannot render a standard page. */
  fallback?: string
}

/** Author input accepted by {@link defineWebView} from `view.config.ts`. */
export type WebViewInput = ViewCommon

/** Author input accepted by {@link defineStandardView} in a merged `ui.*` file. */
export interface StandardViewInput<T> extends ViewCommon {
  /** Host registration slot. Defaults to the id. */
  registration?: string
  /**
   * Host components used by the view. `true` or omitted (default)
   * auto-discovers host components used by the UI modules; `false` declares
   * none; an array declares exactly those components.
   */
  components?: StandardComponentsInput
  /** Webview shown when the host cannot render a standard page. */
  fallback?: string
  /** Preact component rendered by the host. */
  ui: ViewComponent<T>
}

/** A view definition returned by the build-time helpers. */
export interface ViewDefinition extends ViewCommon {
  /** Discriminator shared with other contributions. */
  kind: 'view'
  /** Renderer selected by the helper. */
  renderer: 'standard' | 'webview'
  /** Host registration slot for standard views. */
  registration?: string
  /** Host components used by a standard view, or a boolean auto-discovery switch. */
  components?: StandardComponentsInput
  /** Webview shown when the host cannot render a standard page. */
  fallback?: string
}

/** A merged standard view definition returned by {@link defineStandardView}. */
export interface StandardViewDefinition<T> extends ViewDefinition {
  /** Standard views always use the host renderer. */
  renderer: 'standard'
  /** Host components used by the view, or a boolean auto-discovery switch. */
  components?: StandardComponentsInput
  /** Preact component rendered by the host. */
  ui: ViewComponent<T>
}

const commonKeys = ['id', 'title', 'presentation', 'skeleton', 'icon'] as const
const standardKeys = [...commonKeys, 'renderer', 'registration', 'components', 'fallback'] as const
const webviewKeys = [...commonKeys, 'renderer'] as const
const webviewDefinitionKeys = commonKeys
const mergedKeys = [...commonKeys, 'registration', 'components', 'fallback', 'ui'] as const

function validateCommon(view: Record<string, unknown>, label: string): void {
  if (view.id !== undefined) expectLocalId(view.id, `${label}.id`)
  if (view.title !== undefined) expectString(view.title, `${label}.title`, 160)
  if (view.presentation !== undefined)
    expectEnum(view.presentation, ['page', 'panel', 'dialog'] as const, `${label}.presentation`)
  if (view.skeleton !== undefined) expectEnum(view.skeleton, ['list', 'detail', 'grid'] as const, `${label}.skeleton`)
  if (view.icon !== undefined) {
    const icon = expectRecord(view.icon, `${label}.icon`)
    assertKnownKeys(icon, ['kind', 'id'], `${label}.icon`)
    expectEnum(icon.kind, ['host', 'plugin'] as const, `${label}.icon.kind`)
    expectLocalId(icon.id, `${label}.icon.id`)
  }
}

function validateComponents(value: unknown, label: string): void {
  if (typeof value === 'boolean') return
  normalizeStandardComponents(value, label)
}

function validateStandard(view: Record<string, unknown>, label: string): void {
  if (view.registration !== undefined) expectLocalId(view.registration, `${label}.registration`)
  if (view.fallback !== undefined) expectLocalId(view.fallback, `${label}.fallback`)
  if (view.components !== undefined) validateComponents(view.components, `${label}.components`)
}

/**
 * Defines a view for a `view.config.ts` default export. The renderer defaults
 * to `'standard'`; use {@link defineWebView} for a webview view. The UI module
 * for a standard view lives next to the config as `ui.*`.
 *
 * `view.config.ts` is discovered anywhere below the views root. Values here
 * override metadata extracted from the sibling `ui.*` module. `components`
 * accepts `true` (default) to auto-discover used host components, `false` to
 * declare none, or an explicit array; arrays from both sources are unioned,
 * and an array or `false` on either side disables auto-discovery. A directory
 * that has `view.config.ts` but
 * neither `ui.*` nor `index.html` is a build error; directories without any of
 * the three are ignored.
 *
 * @example
 * ```ts
 * import {defineView} from '@bilimusic/vite-bmplugin/view'
 *
 * export default defineView({title: 'Settings', components: ['Button']})
 * ```
 */
export function defineView<const Definition extends ViewConfigInput>(
  definition: Definition
): Readonly<Definition & {kind: 'view'; renderer: Definition['renderer'] extends 'webview' ? 'webview' : 'standard'}> {
  const view = expectRecord(definition, 'view')
  assertKnownKeys(view, standardKeys, 'view')
  validateCommon(view, 'view')
  const renderer =
    view.renderer === undefined
      ? 'standard'
      : expectEnum(view.renderer, ['standard', 'webview'] as const, 'view.renderer')
  if (renderer === 'standard') validateStandard(view, 'view')
  else assertKnownKeys(view, webviewKeys, 'view')
  return Object.freeze({kind: 'view', renderer, ...definition}) as Readonly<
    Definition & {kind: 'view'; renderer: Definition['renderer'] extends 'webview' ? 'webview' : 'standard'}
  >
}

/**
 * Defines a webview view for a `view.config.ts` default export. The entry is
 * always the sibling `index.html`; `entry` is not configurable.
 */
export function defineWebView<const Definition extends WebViewInput>(
  definition: Definition
): Readonly<Definition & {kind: 'view'; renderer: 'webview'}> {
  const view = expectRecord(definition, 'view')
  assertKnownKeys(view, webviewDefinitionKeys, 'view')
  validateCommon(view, 'view')
  return Object.freeze({...definition, kind: 'view', renderer: 'webview'})
}

/**
 * Defines a standard view whose configuration and UI share one module. The
 * build adapter extracts the metadata statically and replaces this call with a
 * `preactView(ui)` runtime module; the function itself is never executed by the
 * adapter for a merged `ui.*` file.
 *
 * The module is discovered at `src/views/<id>/ui.tsx|ts|jsx|js`, or flat at
 * `src/views/<id>.tsx|jsx`. The id comes from the directory/file name unless
 * this definition or the sibling `view.config.ts` sets one. Title precedence is
 * `view.config.ts` > this `title` > id. `components` accepts `true` (default)
 * to auto-discover host components imported and used by the UI modules,
 * `false` to declare none, or an explicit array; arrays from both sources are
 * unioned, and an array or `false` on either side disables auto-discovery.
 * Standard views render in the host QuickJS realm, so they cannot use DOM
 * globals, Node built-ins or `@bilimusic/plugin-sdk`; call the SDK from the
 * backend entry instead.
 */
export function defineStandardView<T>(
  definition: StandardViewInput<T>
): Readonly<StandardViewInput<T> & {kind: 'view'; renderer: 'standard'}> {
  const view = expectRecord(definition, 'view')
  assertKnownKeys(view, mergedKeys, 'view')
  validateCommon(view, 'view')
  validateStandard(view, 'view')
  if (typeof view.ui !== 'function') fail('view.ui must be a Preact component')
  return Object.freeze({...definition, kind: 'view', renderer: 'standard'})
}
