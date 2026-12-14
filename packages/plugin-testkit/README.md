# @bilimusic/plugin-testkit

Private, in-memory host and SDK for plugin contract tests. It lets a plugin run
its real `activate` function without a desktop build: the testkit provides the
SDK namespaces that plugins need today, validates manifests and tool
descriptors against the installed `@bilimusic/plugin-sdk`, and disposes every
registration when the plugin deactivates.

The package is not published (`private: true`); it is consumed inside the
workspace and by external plugin authors through the local development setup.

## Usage

```ts
import {createTestkit, type TestkitActivate} from '@bilimusic/plugin-testkit'

const activate: TestkitActivate = async sdk => {
  await sdk.mcp.registerTool(
    {
      name: 'music-tools.echo',
      description: 'Echo the input back',
      inputSchema: {type: 'object'},
      risk: 'read',
      confirm: 'never',
      requiredPermissions: ['player.read']
    },
    args => ({echo: args})
  )
}

const kit = createTestkit({
  pluginId: 'music-tools',
  permissions: [{name: 'player.read'}, {name: 'mcp.serve'}]
})
await kit.activate(activate)
await kit.callTool('music-tools.echo', {text: '你好'}) // -> {echo: {text: '你好'}}
await kit.close()
console.assert(kit.toolNames.length === 0)
```

`activate` receives a `MockSdk`, so `sdk.mcp` is typed; a real `Activate`
(whose parameter is the wider `Sdk`) is still assignable to it.

`createTestkit` accepts the manifest permissions, an optional
`grantedPermissions` override (defaults to every declared permission),
`unavailablePermissions` for hosts that report a declared capability as
`available: false` (reason `implementation_missing`), settings
fields, platform/locale/limits and a mock clock. Only permissions the manifest
declared can be granted: `grant` rejects others with `invalid_argument`,
`host.requestPermission` answers `'denied'`, and `getInfo().capabilities`
only lists declared names. `grant` and `revoke` emit `permissionChanged`,
refresh capabilities, and immediately affect which tools are registered or
callable. Like the host, `revoke` unregisters tools whose required permissions
are gone; a later `grant` does not re-register them, so a plugin that still
needs MCP has to register again. `close()` deactivates and permanently rejects
every later call.

## Implemented surface

- `host`: `getInfo`, `requestPermission`, `on('permissionChanged')`.
- `commands`: `bind`, `execute` (bound commands are removed on deactivate).
- `settings`: `read`, `update` with revision checks, `on('changed')`, `onChanged`.
- `diagnostics`: `log`, `readOwn` (100 entries per page).
- `storage`: KV `get`/`scan`/`commit` with partitions, revisions and atomic
  `expected` checks; values must be JSON.
- `mcp`: tool registration with D-31 descriptor validation, `<pluginId>.<tool>`
  names, required-permission checks and disposal on deactivate.
- `blob`: SDK 1.7.0-shaped `sdk.blob` with 256-byte keys, 1 MiB call caps,
  revision checks, pinned read leases (one 1 MiB block per `read`), continuous-
  offset uploads, paged listing, quota accounting and `storage.changed`
  notifications. Operations require `storage.blob`; deactivation and revoking
  it release leases, unfinished uploads and subscriptions while objects
  persist. `kit.blobApi` is the same instance; the older positional `kit.blob`
  helper is independent and kept for existing tests.

## Standard pages and content

Pass the manifest's `permissions` and `contributes` to `createTestkit`.
Use `kit.content.command('open')` for a menu gesture and `sdk.commands.execute`
for a programmatic call. Read `kit.content.pages`, call
`kit.content.send(instance, action, payload)` and close with `sdk.views.close`.
The supplied clock timestamps view events. Artwork handles expire on close.

Register the declared browse and resolve providers through `sdk.extensions.provide`.
After a playback gesture, await `kit.content.settled()` for the selected entry.
Inspect `sdk.player.getQueueEntries(cursor)` and drive prefetch with
`kit.content.resolveEntry(id, 'prefetch')`. The mock checks the order digest
and materializes metadata in batches of 32. It uses the optional `match` fixture
for search, without starting a decoder or a network request.

Every other SDK namespace is a proxy that throws `PluginError('unsupported')`
when accessed, so a test never silently exercises a missing mock.

## Transitional pieces

The installed SDK is 1.7.0: `sdk.blob` and `sdk.mcp` are real, and the legacy
positional `MockBlob` remains only for tests written before `sdk.blob`:

- `MockMcp` models the D-31 tool descriptor, permission rules and the real
  `registerTool` / `unregisterTool` signatures. Both require the granted
  `mcp.serve` permission, and revoking it drops every registered tool;
  `listTools`, `callTool`, `has` and `size` only see tools whose permissions
  are granted. `MockToolRegistration` keeps
  `tool` and `dispose()` as test-only conveniences; the real SDK resolves to
  `{name}` only, so plugin code should not depend on them. `callTool`, `has`,
  `size` and `prune` are also testkit-only helpers.
- `MockBlob` (`kit.blob`) is the old `put(key, bytes)` helper with its own
  180-byte key limit and store. New tests should drive `sdk.blob`; `kit.blobApi`
  exposes the same object for direct assertions.

## Fixtures

`loadPluginFixture(directory)` reads `manifest.json` and an optional
`tools.json` array of tool descriptors. The manifest must use `bmplugin/1`,
`hostApiVersion` 1 or 2, a non-empty platform list from the SDK's
`PLUGIN_PLATFORMS`, and an id matching `^[a-z0-9-]{1,48}$`; entries must stay
inside the fixture directory, and every permission and tool descriptor is
validated against the installed SDK.

## Development

```sh
pnpm --filter @bilimusic/plugin-testkit run build
pnpm exec vitest run --project unit packages/plugin-testkit/src/testkit.test.ts
```
