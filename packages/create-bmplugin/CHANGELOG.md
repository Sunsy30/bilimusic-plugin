# Changelog

All notable changes to `create-bmplugin` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Generated `standard-preact` projects pin `preact` to exactly `11.3.0` and
  their README explains that `preact/hooks` and the JSX runtime come from the
  adapter's pinned Preact 11.3.0 and that other `preact/*` subpaths are
  rejected.
- The CLI ends with a template-aware guide: the next commands, how to open the
  demo (browser preview for custom pages, build-and-install for standard pages),
  useful commands and short editing tips. Generated READMEs gain a matching
  "Preview the demo" section.

### Fixed

- The Svelte view entry now mounts `main.svelte` into `#app` through `main.ts`,
  so opening `/src/views/home/` in a browser shows the example page instead of
  a blank page. The monorepo example uses the same wrapper.
- Generated READMEs and the completion guide run the test script as
  `<package manager> run test`, so Bun does not invoke its built-in runner
  against Vitest files.

### Changed

- Generated projects pin `@bilimusic/plugin-sdk` 1.8.0,
  `@bilimusic/plugin-ui` 1.3.0 and `@bilimusic/plugin-tools` 1.5.0. The SDK
  adds the `Surface`, `Notice`, `Badge`, `Icon` and `Divider` standard
  components and tightens host icon references to the published icon slots.

## [0.3.0] - 2026-12-14

### Added

- Generated projects include annotated examples: a command, a theme, an icon
  theme, activation events, configuration fields and, for standard-preact, an
  interactive example view. Standard-preact always includes them, React, Vue,
  Svelte and vanilla-ts include them unless `--minimal` is set, and the monorepo
  ships an example plugin; view-only stays small. Titles read "Example ..." and
  the examples build and appear immediately, so a new project can be explored and
  edited in place.
- Generated READMEs and sources explain automatic discovery, merge priority and
  where to start editing; generated JSDoc also calls out the QuickJS constraints
  that apply at runtime.

### Changed

- The standard-preact template pins `@bilimusic/plugin-ui` 1.2.0; all generated
  projects pin `@bilimusic/vite-bmplugin` 0.3.0, `@bilimusic/plugin-sdk` 1.5.0
  and `@bilimusic/plugin-tools` 1.3.0. The newer SDK adds plugin-private blob
  storage (`sdk.blob`) and the `storage.blob` / `mcp.serve` permissions, so
  templates type-check against the APIs published with BiliMusic 0.6.0.

## [0.2.0] - 2026-12-13

### Added

- The generated `standard-preact` project keeps the view metadata and the Preact
  UI in one `src/views/home/ui.tsx` module, uses `defineStandardView()`, and
  type-checks it in a dedicated views tsconfig.

### Changed

- **Breaking:** standard view templates now require `@bilimusic/vite-bmplugin`
  0.2.0, which discovers views under `src/views` and defaults `defineView()` to
  the standard renderer.

### Removed

- The `standard-js`, `standard-vue`, and `standard-svelte` standards templates;
  Vue, React, and Svelte projects continue to use their WebView templates.
