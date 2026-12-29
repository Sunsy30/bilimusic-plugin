# Changelog

All notable changes to `@bilimusic/plugin-testbed-client` are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Session methods for `state`, `install`, `patchInstall`, `activate`,
  `deactivate` and `uninstall`, including `bmplugin.config` dependency
  discovery, `optional` path skipping and grant options.
- Local package resolution for server-initiated `resolvePackage`: `.bmplugin`
  files, package directories and dev/production builds for overrides, plus
  bounded fallback root scanning with version selection and ambiguity detection.
- `eval` with layered `evalConfig` precedence, RFC 6901 `hideDeep` pointer
  restoration to `HiddenDeep` sentinels, exact UTF-8 result length limits and
  remote eval error passthrough.
- Public types for eval, install, patch, activation, state and grant options.

## [0.1.0] - 2026-12-29

### Added

- Initial `plugin testbed contract client / E2E driver`: endpoint resolution,
  one-time Bearer token handshake, session lifecycle and cleanup.
- Session methods for `state`, `install`, `patchInstall`, `activate`,
  `deactivate` and `uninstall`, including `bmplugin.config` dependency
  discovery, `optional` path skipping and grant options.
- Local package resolution for server-initiated `resolvePackage`: `.bmplugin`
  files, package directories and dev/production builds for overrides, plus
  bounded fallback root scanning with version selection and ambiguity detection.
- `eval` with layered `evalConfig` precedence, RFC 6901 `hideDeep` pointer
  restoration to `HiddenDeep` sentinels, exact UTF-8 result length limits and
  remote eval error passthrough.
