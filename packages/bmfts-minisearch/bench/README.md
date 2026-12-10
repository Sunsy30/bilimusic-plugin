# Tier 0 bench

`music-3k.ts` measures build, serialize, memory-store round-trip and open on the
committed `fixtures/music-3k` corpus at 100k / 300k / 400k characters and on the
full 3k documents. Every slice runs twice: with the production `storeFields`
(`chunkId`, `docId`, `title`, `lineStart`) and without any stored fields, so the
envelope difference between the two is visible.

It is the Node baseline for FTS-12b; the QuickJS/mobile measurements stay with
FTS-10 and are not claimed here.

```sh
pnpm --filter bmfts-minisearch run build
pnpm --filter bmfts-minisearch run bench
pnpm --filter bmfts-minisearch run bench -- --json
pnpm --filter bmfts-minisearch run bench -- --gate
```

The default run reports `PASS`/`FAIL` per D3 budget but exits 0: the current
uncompressed JSON envelope is expected to exceed the post-codec budget until
FTS-15/FTS-16 land. `--gate` turns the same checks into a non-zero exit for a
future CI or release job.

## Reading the numbers

- `envelope` is the byte length returned by `serialize()`, i.e. the payload an
  `IndexStore` persists. `open ms` and `open heap` are measured on a fresh
  engine after closing the writer and running GC twice; they include decoding
  the envelope and rebuilding the MiniSearch index.
- `open heap` is a heap _delta_, so it moves with GC timing and with the
  runtime. Treat it as an order-of-magnitude signal, not a precise figure; run
  the bench with `--expose-gc` (the package script does) and compare ratios
  between slices rather than absolute megabytes.
- Numbers are machine-specific. When recording a baseline in a PR, include the
  `runtime` block from `--json` and the command used.

## Known gaps

- No engine-level payload cap: nothing emits `index_too_large` yet, so the
  over-limit behavior from the Tier 0 plan is unverified. A cap has to land
  together with the codec, otherwise the current 100k-character slice already
  exceeds any sensible limit.
- Only the Node runtime is covered. FTS-10 owns the QuickJS matrix.

`bench/` stays out of the published tarball because the package only ships
`dist`; `scripts/check-package.test.ts` enforces that.
