# Changelog

All notable changes to `@sunsy30-repo/bmfts-minisearch` are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- `@sunsy30-repo/bmfts-minisearch/blob`: `createBlobIndexStore(sdk.blob)` implements
  the `IndexStore` contract on the host's plugin-private blob storage, with
  escaped keys under an `fts/` namespace, chunked reads and uploads above the
  host's 1 MiB call cap, and paginated listings.
- BMPC payload framing with optional raw deflate (`fflate` 0.8.4, level 6 by
  default, 4 KiB size threshold): `payloadCodec`, `payloadCompressionLevel`
  and `payloadCompressionThresholdBytes` options, deterministic bytes,
  `stats.bytes` covering the final envelope, pre-inflate 32 MiB limit and
  bounded inflate. `open()` reads BMPC v1 payloads and legacy headerless
  UTF-8 JSON payloads; payload options do not enter `configHash`.

### Changed

- `serialize()` now writes a BMPC payload by default (compressed when it
  shrinks the payload) instead of raw headerless JSON. Readers from before
  BMPC support reject these payloads; this release's `open()` still accepts
  payloads written by them. `engine.version` is unchanged because the
  payload header carries its own `payloadFormatVersion`.

## [0.6.1] - 2026-12-12

### Changed

- This package starts tracking its changes in this file from 0.6.1; earlier
  releases are documented on the GitHub Releases page.
