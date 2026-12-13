# Changelog

All notable changes to `create-bmplugin` are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Changed

- Generated projects pin `@bilimusic/plugin-sdk` 1.5.0 and `@bilimusic/plugin-tools`
  1.3.0. The newer SDK adds plugin-private blob storage (`sdk.blob`) and the
  `storage.blob` / `mcp.serve` permissions, so templates type-check against the
  APIs published with BiliMusic 0.6.0.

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
