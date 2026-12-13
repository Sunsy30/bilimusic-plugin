#!/usr/bin/env node
// Build-time benchmark and regression guard for the Vite adapter. Run after a
// package build so the benchmark exercises the published entry points:
//
//   pnpm --filter @bilimusic/vite-bmplugin run build
//   pnpm --filter @bilimusic/vite-bmplugin run bench
//
// Absolute timings are machine-specific, so `--gate` only enforces ratios
// measured in the same process: sourcemap overhead and the cost of extra views
// against a one-view baseline, plus a generous absolute ceiling for a hung
// build. `--json` prints only the report; `--gate` exits 1 when a check fails.
import {cp, mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import {createRequire} from 'node:module'
import {tmpdir} from 'node:os'
import {dirname, join} from 'node:path'
import process from 'node:process'
import {createBuilder, version as viteVersion} from 'vite'
import {bilimusic} from '../dist/index.js'

interface CaseSpec {
  readonly name: string
  readonly views: number
  readonly sourcemap: boolean
}

interface CaseReport {
  readonly name: string
  readonly runsMs: readonly number[]
  readonly p50Ms: number
  readonly p95Ms: number
}

interface GateReport {
  readonly name: string
  readonly value: number
  readonly budget: number
  readonly passed: boolean
}

const CASES: readonly CaseSpec[] = [
  {name: 'one-view', views: 1, sourcemap: false},
  {name: 'four-views', views: 4, sourcemap: false},
  {name: 'one-view-sourcemap', views: 1, sourcemap: true}
]

/** Unrecorded warmup runs per case, then interleaved measured runs. */
const RUNS = 3

/**
 * Ratio budgets absorb runner speed. A shared `sourcesContent` pass roughly
 * doubles output work; four inputs should stay well below six baseline builds.
 */
const BUDGETS = {
  baselineMs: 20_000,
  sourcemapRatio: 2.5,
  viewScalingRatio: 6
} as const

function median(values: readonly number[]): number {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  if (sorted.length % 2 === 1) return sorted[middle] as number
  return ((sorted[middle - 1] as number) + (sorted[middle] as number)) / 2
}

function nearestRank(values: readonly number[], percentile: number): number {
  const sorted = [...values].sort((left, right) => left - right)
  const index = Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1)
  return sorted[index] as number
}

function viewFiles(index: number): Record<string, string> {
  const directory = `src/views/view${index}`
  return {
    [`${directory}/view.config.ts`]: `export default {kind: 'view', title: 'View ${index}'}\n`,
    [`${directory}/index.html`]:
      `<!doctype html>\n<html><head><title>View ${index}</title></head>` +
      `<body><div id="app"></div><script type="module" src="./main.ts"></script></body></html>\n`,
    [`${directory}/main.ts`]:
      "import {encodeSdkValue} from '@bilimusic/plugin-sdk'\n" +
      `document.body.dataset.sdk = String(encodeSdkValue(new Uint8Array([${index}])))\n`
  }
}

function projectFiles(spec: CaseSpec): Record<string, string> {
  const files: Record<string, string> = {
    'package.json': '{"name": "author.bench", "version": "1.0.0", "type": "module"}\n',
    'bmplugin.config.ts': "export default {manifest: {id: 'author.bench', platforms: ['windows']}}\n",
    'src/main.ts':
      "import {PluginError} from '@bilimusic/plugin-sdk'\nexport const activate = (): string => PluginError.name\n"
  }
  for (let index = 0; index < spec.views; index += 1) Object.assign(files, viewFiles(index))
  return files
}

async function write(root: string, relativePath: string, content: string): Promise<void> {
  const file = join(root, relativePath)
  await mkdir(dirname(file), {recursive: true})
  await writeFile(file, content, 'utf8')
}

/**
 * One shared temp directory keeps a single SDK copy for every case; projects
 * below it resolve `@bilimusic/plugin-sdk` by walking up to that node_modules.
 */
async function createBase(): Promise<string> {
  const base = await mkdtemp(join(tmpdir(), 'vite-bmplugin-bench-'))
  const sdkRoot = dirname(createRequire(import.meta.url).resolve('@bilimusic/plugin-sdk'))
  const sdkPackage = join(base, 'node_modules/@bilimusic/plugin-sdk')
  await mkdir(dirname(sdkPackage), {recursive: true})
  await cp(sdkRoot, sdkPackage, {recursive: true})
  return base
}

async function createProject(base: string, spec: CaseSpec): Promise<string> {
  const root = await mkdtemp(join(base, `${spec.name}-`))
  for (const [path, content] of Object.entries(projectFiles(spec))) await write(root, path, content)
  return root
}

async function measureBuild(root: string, sourcemap: boolean): Promise<number> {
  const start = performance.now()
  const builder = await createBuilder({
    root,
    configFile: false,
    logLevel: 'silent',
    plugins: [bilimusic({sourcemap})]
  })
  await builder.buildApp()
  return Number((performance.now() - start).toFixed(1))
}

function gate(name: string, value: number, budget: number): GateReport {
  return {name, value, budget, passed: value <= budget}
}

function report(cases: readonly CaseReport[]): Record<string, unknown> {
  const byName = new Map(cases.map(entry => [entry.name, entry]))
  const baseline = byName.get('one-view')?.p50Ms ?? 0
  const sourcemap = byName.get('one-view-sourcemap')?.p50Ms ?? 0
  const fourViews = byName.get('four-views')?.p50Ms ?? 0
  const gates = [
    gate('one-view p50 ms', baseline, BUDGETS.baselineMs),
    gate('sourcemap ratio', sourcemap / baseline, BUDGETS.sourcemapRatio),
    gate('four-views ratio', fourViews / baseline, BUDGETS.viewScalingRatio)
  ]
  return {
    runtime: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      vite: viteVersion,
      runs: RUNS
    },
    cases,
    gates,
    passed: gates.every(entry => entry.passed)
  }
}

function print(reportValue: Record<string, unknown>, json: boolean): void {
  if (json) {
    console.log(JSON.stringify(reportValue, null, 2))
    return
  }
  const runtime = reportValue.runtime as Record<string, unknown>
  console.log(`Node ${runtime.node} · ${runtime.platform}/${runtime.arch} · Vite ${runtime.vite} · ${RUNS} runs`)
  for (const entry of reportValue.cases as readonly CaseReport[]) {
    console.log(
      `${entry.name.padEnd(20)} p50 ${String(entry.p50Ms).padStart(8)} ms   p95 ${String(entry.p95Ms).padStart(8)} ms`
    )
  }
  for (const entry of reportValue.gates as readonly GateReport[]) {
    const mark = entry.passed ? 'PASS' : 'FAIL'
    console.log(`${mark}  ${entry.name}: ${entry.value.toFixed(2)} (budget ${entry.budget})`)
  }
}

async function main(): Promise<void> {
  const json = process.argv.includes('--json')
  const gated = process.argv.includes('--gate')
  const base = await createBase()
  const roots = new Map<string, string>()
  const samples = new Map<string, number[]>()
  try {
    for (const spec of CASES) {
      roots.set(spec.name, await createProject(base, spec))
      samples.set(spec.name, [])
      await measureBuild(roots.get(spec.name) as string, spec.sourcemap)
    }
    for (let round = 0; round < RUNS; round += 1) {
      const order = [...CASES.slice(round), ...CASES.slice(0, round)]
      for (const spec of order) {
        const ms = await measureBuild(roots.get(spec.name) as string, spec.sourcemap)
        samples.get(spec.name)?.push(ms)
      }
    }
    const cases = CASES.map(spec => {
      const runsMs = samples.get(spec.name) ?? []
      return {name: spec.name, runsMs, p50Ms: median(runsMs), p95Ms: nearestRank(runsMs, 95)}
    })
    const reportValue = report(cases)
    print(reportValue, json)
    if (gated && !reportValue.passed) process.exitCode = 1
  } finally {
    await rm(base, {recursive: true, force: true})
  }
}

await main()
