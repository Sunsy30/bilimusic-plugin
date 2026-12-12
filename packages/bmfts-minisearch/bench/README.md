# Tier 0 bench

`music-3k.ts` measures build, serialize, memory-store round-trip and open on the
committed `fixtures/music-3k` corpus at 100k / 300k / 400k characters and on the
full 3k documents. Every slice runs twice: with the production `storeFields`
(`chunkId`, `docId`, `title`, `lineStart`) and without any stored fields, so the
envelope difference between the two is visible.

It is the Node baseline for FTS-12b; the QuickJS/mobile measurements stay with
FTS-10 and are not claimed here.

```sh
pnpm --filter @sunsy30-repo/bmfts-minisearch run build
pnpm --filter @sunsy30-repo/bmfts-minisearch run bench
pnpm --filter @sunsy30-repo/bmfts-minisearch run bench -- --json
pnpm --filter @sunsy30-repo/bmfts-minisearch run bench -- --gate
```

The default run reports `PASS`/`FAIL` per D3 budget but exits 0: the current
uncompressed JSON envelope is expected to exceed the post-codec budget until
FTS-15/FTS-16 land. `--gate` turns the same checks into a non-zero exit for a
future CI or release job.

## Method

- Before any case, one unrecorded warmup runs both variants through
  add → serialize → store → open → search on 64 documents, so the first case
  does not pay the JIT and GC cold start.
- Each variant runs three times per slice, interleaved (`stores`, `no-stores`,
  `no-stores`, `stores`, `stores`, `no-stores`) so neither variant always sits
  in the warm last slot. Latency and heap metrics are the median of the three
  runs; `--json` reports `runs` and `aggregation` next to each case.
- `envelope`, `documents` and `terms` are deterministic; the bench fails if the
  runs of one variant disagree on them.
- `openPeakHeapBytes` matches the budget key. It is a heap _delta_ measured
  after closing the writer and running GC twice, so it still moves with GC
  timing and with the runtime. Treat it as an order-of-magnitude signal and
  compare ratios between slices rather than absolute megabytes.
- `--json` includes the D3 thresholds under `budget` and the runtime block, so
  a pasted report is self-contained.
- Numbers are machine-specific. Record the runtime block and command with any
  baseline.
- Node runs a JIT, so the warmup and interleaving above make the comparison
  between variants fair but do not describe the embedded target. The planned
  QuickJS runtime is an interpreter without a JIT: expect slower timings and a
  different GC/heap profile there. FTS-10 must rerun this bench under QuickJS
  and set its own budgets; treat the Node numbers as a best-case baseline, not
  as the mobile expectation.

## Known gaps

- No engine-level payload cap: nothing emits `index_too_large` yet, so the
  over-limit behavior from the Tier 0 plan is unverified. A cap has to land
  together with the codec, otherwise the current 100k-character slice already
  exceeds any sensible limit.
- Only the Node runtime is covered. FTS-10 owns the QuickJS matrix.

`bench/` stays out of the published tarball because the package only ships
`dist`; `scripts/check-package.test.ts` enforces that.
