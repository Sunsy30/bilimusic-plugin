# Changelog

All notable changes to `@sunsy30-repo/bmfts-minisearch` are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.7.0] - 2026-12-25

### Added

- `@sunsy30-repo/bmfts-minisearch/blob`: `createBlobIndexStore(sdk.blob)` implements
  the `IndexStore` contract on the host's plugin-private blob storage, with
  escaped keys under an `fts/` namespace, chunked reads and uploads above the
  host's 1 MiB call cap, and paginated listings.
- BMPC payload framing with optional raw deflate (`fflate` 0.8.4, level 6 by
  default, 4 KiB size threshold): `payloadCodec`, `payloadCompressionLevel`
  and `payloadCompressionThresholdBytes` options, deterministic bytes,
  `stats.bytes` covering the final envelope, pre-inflate 32 MiB limit and
  bounded inflate. `payloadCodec` accepts `'frozen'`, `'frozen-deflate'` (the
  default) and the development/compatibility JSON fallbacks `'json-deflate'`
  and `'json'`; payload options do not enter `configHash`.
- FrozenMiniSearch snapshots (`@yoch/frozenminisearch` 1.13.0, pinned exactly):
  build-time MiniSearch handles `add`/`remove`/`search`, while `serialize()`
  sorts documents by id (Unicode code point order, shared with search tie-break)
  and writes a Frozen snapshot as BMPC v3 with raw deflate by default.
  Snapshots use the `bmfts.frozen` engine id while JSON fallbacks keep
  `bmfts.minisearch`; `open()` accepts both ids only with a matching payload
  body and rejects cross combinations with `unsupported_format`. Frozen
  snapshot version or format revision mismatches map to `unsupported_format`;
  other Frozen load failures map to `parse_error`.

### Changed

- `serialize()` now writes a compressed BMPC v3 Frozen snapshot by default
  instead of headerless JSON. `open()` loads Frozen snapshots read-only:
  `add`/`remove` and a repeated `open()` fail with `invalid_config`, and a
  post-open `serialize()` replays the opened payload bytes. While an async
  `open()` is in flight, other index operations reject with `invalid_config`
  and a `close()` during it cancels the commit without resurrecting the
  instance. `open()` still reads BMPC v1 JSON/deflate and legacy headerless
  UTF-8 JSON payloads under `bmfts.minisearch` as development/test fallbacks;
  Frozen snapshots with `bmfts.minisearch` from prereleases are rejected with
  `unsupported_format` and need a rebuild; readers from before BMPC support
  reject the new payloads.
- Package and `engine.version` are bumped to `0.7.0`. `open()` requires an
  exact engine version match and rejects indexes from older versions (including
  0.6.x) with `unsupported_format`, requiring a rebuild.

## [0.6.1] - 2026-12-12

### Changed

- This package starts tracking its changes in this file from 0.6.1; earlier
  releases are documented on the GitHub Releases page.
