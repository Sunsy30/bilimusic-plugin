# Build bench

`build.ts` measures the adapter against a generated fixture: one custom view,
four custom views and one custom view with production sourcemaps. Each case
runs a warmup followed by three interleaved `createBuilder().buildApp()` runs,
so a slow first build does not bias one case.

```sh
pnpm --filter @bilimusic/vite-bmplugin run build
pnpm --filter @bilimusic/vite-bmplugin run bench
pnpm --filter @bilimusic/vite-bmplugin run bench -- --json
pnpm --filter @bilimusic/vite-bmplugin run bench -- --gate
```

The default run reports PASS/FAIL but exits 0. `--gate` turns the checks into a
non-zero exit; CI runs it on the ubuntu checks job.

## Method

- Absolute milliseconds are machine-specific and are reported for context only.
  CI runners vary by more than an order of magnitude, so the gates are ratios
  measured in the same process: `one-view-sourcemap / one-view` and
  `four-views / one-view`, plus a generous 20 s ceiling that only catches a
  hung build.
- Cases are interleaved and rotated each round so no case always runs last.
- Fixtures share one temp directory with a single copy of
  `@bilimusic/plugin-sdk`; the project roots resolve it by walking up.
- Budgets live in `BUDGETS`. Raising one needs a note in the change that
  explains the new cost, not just a green run.
