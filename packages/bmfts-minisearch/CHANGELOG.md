# Changelog

All notable changes to `@sunsy30-repo/bmfts-minisearch` are documented here. The
format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

### Added

- `@sunsy30-repo/bmfts-minisearch/blob`: `createBlobIndexStore(sdk.blob)` implements
  the `IndexStore` contract on the host's plugin-private blob storage, with
  escaped keys under an `fts/` namespace, chunked reads and uploads above the
  host's 1 MiB call cap, and paginated listings.

## [0.6.1] - 2026-12-12

### Changed

- This package starts tracking its changes in this file from 0.6.1; earlier
  releases are documented on the GitHub Releases page.
