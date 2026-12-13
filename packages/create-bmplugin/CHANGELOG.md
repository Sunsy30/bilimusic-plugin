# Changelog

All notable changes to `create-bmplugin` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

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
