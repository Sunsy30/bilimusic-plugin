# Changelog

All notable changes to `@bilimusic/vite-bmplugin` are documented here. The format
follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and entries are
written for plugin authors rather than for the monorepo.

## [Unreleased]

### Added

- Standard views auto-discover host components by default. `components`
  accepts `true` (or omitted, the default) to statically find host components
  imported and used by `ui.*` and the local component modules it imports,
  `false` to disable auto-discovery and omit the manifest list, or an explicit
  array to declare components manually. Arrays or `false` on either
  `view.config.ts` or `defineStandardView` disable auto-discovery; explicit
  arrays from both sources are unioned. Only actually used imports,
  re-exports, namespace reads and destructured `components` members are
  registered; unresolved relative imports and unknown host components found
  during auto-discovery fail the build.

### Changed

- Standard views resolve `preact/hooks`, `preact/jsx-runtime` and
  `preact/jsx-dev-runtime` from the adapter's own pinned `preact` 11.3.0
  dependency instead of the author project's install; `preact` core stays
  external to the host, and other `preact/*` subpaths such as `preact/compat`
  are rejected at build time. The adapter now depends on `preact` 11.3.0
  directly and no longer declares an optional `preact` peer.
- Plugin sources are resolved and type-checked against `@bilimusic/plugin-sdk`
  1.8.0 and `@bilimusic/plugin-tools` 1.5.0. The SDK adds the `Surface`,
  `Notice`, `Badge`, `Icon` and `Divider` standard components and restricts host
  icon references to the published icon slots; `defineView`,
  `defineStandardView`, commands, views and slots now reject unknown host icon
  ids while `{kind: 'plugin', id}` keeps the local id rules.

## [0.3.0] - 2026-12-14

### Added

- Source maps for the backend entry, WebView views and standard pages, following
  Vite's `build.sourcemap` setting, where any value other than `false` enables
  maps. With neither `sourcemap` nor `build.sourcemap` set,
  development builds emit `.map` files next to each module so stack frames resolve
  to `src/`, while production builds omit them. An explicit `sourcemap` option
  takes precedence; maps requested for production are packaged and counted in the
  upload size. `sources` are package-relative and carry the original text in
  `sourcesContent`.

### Changed

- Plugin sources are resolved and type-checked against `@bilimusic/plugin-sdk`
  1.5.0 and `@bilimusic/plugin-tools` 1.3.0.
- Standard view `components` are validated against the host component list when the
  manifest is built, and the generated types name the standard view entry
  (`StandardViewContribution`) and the host component union (`HostComponentName`)
  instead of inline `Extract<...>` casts.
- The README and public API JSDoc document automatic discovery, default values,
  configuration-file candidates and merge priority, so editor hover and the package
  page explain how a project is assembled.

## [0.2.0] - 2026-12-13

### Added

- `defineStandardView()` declares a standard view from a single
  `src/views/<id>/ui.tsx` (or flat `src/views/<id>.tsx`) module. The build extracts
  its metadata statically with oxc-parser and compiles only the declarations the UI
  references; source modules are never executed.
- `defineWebView()` marks an existing WebView entry without repeating
  `renderer: 'webview'`.
- `view.config.ts` can override individual fields of a discovered view; `components`
  is the union of both declarations, and components may be host component objects
  from `@bilimusic/plugin-ui/preact` or canonical names.
- `./view` types are structural, so WebView-only plugins no longer need `preact`
  installed. Standard view projects need `preact` and `@bilimusic/plugin-ui`.

### Changed

- **Breaking:** `defineView()` now defaults to `renderer: 'standard'`. Existing
  WebView configs must use `defineWebView()` or set `renderer: 'webview'`
  explicitly.
- Standard view UI entries follow the source layout: `src/views/settings/ui.tsx`
  builds to `code/settings/ui.js`, and a flat `src/views/home.tsx` builds to
  `code/home/ui.js`.
- The nested page build requires a discovered page for every standard manifest
  view instead of guessing a `src/ui` path from `uiEntry`.

### Fixed

- Report the expected `src/views` layout when a standard view has no discovered
  module, instead of failing on an unrelated missing file.
