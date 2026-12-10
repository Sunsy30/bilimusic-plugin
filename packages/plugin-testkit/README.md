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

const kit = createTestkit({pluginId: 'music-tools', permissions: [{name: 'player.read'}]})
await kit.activate(activate)
await kit.callTool('music-tools.echo', {text: '你好'}) // -> {echo: {text: '你好'}}
await kit.close()
console.assert(kit.toolNames.length === 0)
```

`activate` receives a `MockSdk`, so `sdk.mcp` is typed; a real
`Activate` (whose parameter is the wider `Sdk`) is still assignable to it.

`createTestkit` accepts the manifest permissions, an optional
`grantedPermissions` override (defaults to every declared permission), settings
fields, platform/locale/limits and a mock clock. Only permissions the manifest
declared can be granted: `grant` rejects others with `invalid_argument`,
`host.requestPermission` answers `'denied'`, and `getInfo().capabilities`
only lists declared names. `grant` and `revoke` emit `permissionChanged`,
refresh capabilities, and immediately affect which tools are listed or
callable. `close()` deactivates and permanently rejects every later call.

## Implemented surface

- `host`: `getInfo`, `requestPermission`, `on('permissionChanged')`.
- `commands`: `bind`, `execute` (bound commands are removed on deactivate).
- `settings`: `read`, `update` with revision checks, `on('changed')`, `onChanged`.
- `diagnostics`: `log`, `readOwn` (100 entries per page).
- `storage`: KV `get`/`scan`/`commit` with partitions, revisions and atomic
  `expected` checks; values must be JSON.
- `mcp`: tool registration with D-31 descriptor validation, `<pluginId>.<tool>`
  names, required-permission checks and disposal on deactivate.
- `blob`: in-memory byte store with copy-on-read/write and the 180 UTF-8 byte
  key limit planned for `sdk.blob`. Unlike the bmfts file store, the mock
  rejects empty keys until the `sdk.blob` contract decides whether they are
  valid.

Every other SDK namespace is a proxy that throws `PluginError('unsupported')`
when accessed, so a test never silently exercises a missing mock.

## Transitional pieces

The installed SDK (1.1.0) does not expose MCP or blob yet. `sdk.mcp` and
`sdk.blob` are stand-ins for the planned surface:

- `MockMcp` models the D-31 tool descriptor and permission rules. When MCP-03
  ships, this mock will be aligned with the real signatures only; the intent is
  that plugin tests written against it keep working.
- `MockBlob` follows the planned `sdk.blob` contract (put/get/delete/list/usage)
  and will be swapped for the real namespace, or kept as the test host
  implementation, whichever the SDK package defines.

## Fixtures

`loadPluginFixture(directory)` reads `manifest.json` and an optional
`tools.json` array of tool descriptors. The manifest must use `bmplugin/1`,
`hostApiVersion` 1 or 2, a non-empty platform list from the SDK's
`PLUGIN_PLATFORMS`, and an id matching `^[a-z0-9-]{1,48}# @bilimusic/plugin-testkit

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

const kit = createTestkit({pluginId: 'music-tools', permissions: [{name: 'player.read'}]})
await kit.activate(activate)
await kit.callTool('music-tools.echo', {text: '你好'}) // -> {echo: {text: '你好'}}
await kit.deactivate()
await kit.close()
console.assert(kit.toolNames.length === 0)
```

`activate` receives a `MockSdk`, so `sdk.mcp` is typed; a real
`Activate` (whose parameter is the narrower `Sdk`) is still assignable to it.

`createTestkit` accepts the manifest permissions, an optional
`grantedPermissions` override (defaults to every declared permission), settings
fields, platform/locale/limits and a mock clock. Only permissions the manifest
declared can be granted: `grant` rejects others with `invalid_argument`,
`host.requestPermission` answers `'denied'`, and `getInfo().capabilities`
only lists declared names. `grant` and `revoke` emit `permissionChanged`,
refresh capabilities, and immediately affect which tools are listed or
callable. `close()` deactivates and permanently rejects every later call.

## Implemented surface

- `host`: `getInfo`, `requestPermission`, `on('permissionChanged')`.
- `commands`: `bind`, `execute` (bound commands are removed on deactivate).
- `settings`: `read`, `update` with revision checks, `on('changed')`, `onChanged`.
- `diagnostics`: `log`, `readOwn` (100 entries per page).
- `storage`: KV `get`/`scan`/`commit` with partitions, revisions and atomic
  `expected` checks; values must be JSON.
- `mcp`: tool registration with D-31 descriptor validation, `<pluginId>.<tool>`
  names, required-permission checks and disposal on deactivate.
- `blob`: in-memory byte store with copy-on-read/write and the 180 UTF-8 byte
  key limit planned for `sdk.blob`. Unlike the bmfts file store, the mock
  rejects empty keys until the `sdk.blob` contract decides whether they are
  valid.

Every other SDK namespace is a proxy that throws `PluginError('unsupported')`
when accessed, so a test never silently exercises a missing mock.

## Transitional pieces

The installed SDK (1.1.0) does not expose MCP or blob yet. `sdk.mcp` and
`sdk.blob` are stand-ins for the planned surface:

- `MockMcp` models the D-31 tool descriptor and permission rules. When MCP-03
  ships, this mock will be aligned with the real signatures only; the intent is
  that plugin tests written against it keep working.
- `MockBlob` follows the planned `sdk.blob` contract (put/get/delete/list/usage)
  and will be swapped for the real namespace, or kept as the test host
  implementation, whichever the SDK package defines.

## Fixtures

; entries must stay
inside the fixture directory, and every permission and tool descriptor is
validated against the installed SDK.

## Development

```sh
pnpm --filter @bilimusic/plugin-testkit run build
pnpm exec vitest run --project unit packages/plugin-testkit/src/testkit.test.ts
```
