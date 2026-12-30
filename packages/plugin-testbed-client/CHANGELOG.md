# Changelog

All notable changes to `@bilimusic/plugin-testbed-client` are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- Client full-chain E2E spec (`e2e/testbed-client.spec.ts`) over the stub wire, spawned fake testbed process and fake adb, referencing shared behaviour scenario IDs; real testbed runs only when `BILIMUSIC_TESTBED_BIN` is set and is skipped otherwise. The spec now runs in the `push` check (`ci-local.ts push`), so local pre-push and the Ubuntu Node 24 PR CI job execute it.

- Android launch ownership via one-time 128-bit `launchId`: profile marker
  (`<profile>/marker.json`), run-as-written one-time bootstrap file
  (`run/bootstrap/<launchId>.json`), launch intent carrying only `launchId`,
  per-request launch failure records (`run/launches/<launchId>.json`) polled
  while waiting for ready, and `ReadyRecord`/`ExitRecord` optional `launchId`
  with `LaunchFailureRecord`/`AndroidProfileMarker` types.
- Dual-task regression scenario `launch-single-instance-dual-task`: a second
  launch rejected with `lock_busy` fails per request without force-stopping the
  package, deleting profiles or disturbing the first session.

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
- Android E2E environment and host orchestration: `AndroidE2eEnvironment` in the shared
  `E2eEnvironment` union, adb/AVD device selection and boot wait, APK sidecar/sha256/version
  and debuggable checks, optional `adb install -r`, multi-version discovery without
  destructive cleanup, per-profile run files via `run-as`, `adb forward` control/CDP
  ports, exit-record observation and best-effort resource cleanup.
- CDP helpers `testbed.cdp.config()` / `testbed.cdp.connect()`: direct and Android
  `adb-webview` discovery, target selection, lazy optional `playwright-core` peer
  (`>=1.66.0 <2`) and custom connectors; the default connector matches the selected
  target's page by URL/title and fails closed with `cdp_target_not_found`, with tracked
  config/session cleanup on close.
- `HostAdapter`/`HostRuntime` abstraction shared by local and Android hosts,
  `ExitRecord`/`TestbedCloseResult` public types and Android/CDP error codes; Android
  first version is covered by fake adb/runtime contract tests without requiring a device.

### Changed

- Android cleanup re-validates the profile marker, the profile's own
  `run/ready.json` (`launchId` and connected `instanceId`) and the live process
  ids. `am force-stop` and ephemeral-profile deletion require the connected
  `ready.pid` to be among the live pids when the package is running; a live
  foreign process (another launch's instance) blocks both. When the package has
  no live process, no `force-stop` is sent and the ephemeral profile is removed
  only if marker and ready still match this launch.
- Android ready records must report `launchId === this launchId`; records
  without `launchId` (or with another id) are ignored fail-closed until timeout.
- `LaunchFailureRecord.reason` is restricted to the host vocabulary
  (`lock_busy`, `bootstrap_invalid`, `bootstrap_expired`, `bootstrap_consumed`,
  `startup_failed`); client-side diagnostics use `AndroidLaunchDiagnostic`
  (`profile_owner_mismatch`) in `launch_failed` `details.diagnostic`.
- Legacy exit ownership (owner without `launchId`) ignores exit records that
  carry a `launchId`.
- Android exit-record observation attributes only records matching the
  connected instance and owner `launchId`, ignoring foreign records and never
  inferring an exit code (`terminated_without_record` when missing).
- APK sidecar `<apk>.sidecar.json` is the canonical path; legacy `<apk>.json`
  remains as a deprecated fallback.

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
