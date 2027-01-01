import {createHash, randomBytes} from 'node:crypto'
import {mkdir, writeFile} from 'node:fs/promises'
import {join, relative, resolve, sep} from 'node:path'

/** Maximum characters kept for a single traced string. */
const DEFAULT_MAX_STRING_LENGTH = 2_000
/** Maximum nested depth kept while sanitizing trace data. */
const DEFAULT_MAX_DEPTH = 8
/** Maximum array items kept while sanitizing trace data. */
const DEFAULT_MAX_ARRAY_LENGTH = 100
/** Key fragments whose values are always redacted from artifacts. */
const SENSITIVE_KEY_FRAGMENTS = [
  'token',
  'authorization',
  'secret',
  'password',
  'passwd',
  'cookie',
  'credential',
  'api-key',
  'api_key',
  'apikey'
]

function isSensitiveKey(key: string): boolean {
  const lower = key.toLowerCase()
  return SENSITIVE_KEY_FRAGMENTS.some(fragment => lower.includes(fragment))
}

let attemptCounter = 0

const OUTPUT_DEFAULTS = {
  maxDepth: DEFAULT_MAX_DEPTH,
  maxArrayLength: DEFAULT_MAX_ARRAY_LENGTH,
  maxStringLength: DEFAULT_MAX_STRING_LENGTH
}

/** Options controlling how artifact values are sanitized before writing. */
export interface SanitizeOptions {
  maxDepth?: number
  maxArrayLength?: number
  maxStringLength?: number
}

function truncateString(value: string, maxLength: number): string {
  if (value.length <= maxLength) return value
  return `${value.slice(0, maxLength)}…<truncated ${String(value.length - maxLength)} chars>`
}

function sanitizeString(value: string, maxStringLength: number): string {
  return truncateString(value, maxStringLength)
}

function sanitizeError(error: Error, options: Required<SanitizeOptions>): Record<string, unknown> {
  return {
    name: error.name,
    message: sanitizeString(error.message, options.maxStringLength),
    ...(typeof error.stack === 'string' ? {stack: truncateString(error.stack, 4_000)} : {})
  }
}

function sanitizeArray(
  items: readonly unknown[],
  depth: number,
  seen: WeakSet<object>,
  options: Required<SanitizeOptions>
): unknown[] {
  const result = items.slice(0, options.maxArrayLength).map(item => sanitizeValue(item, depth + 1, seen, options))
  if (items.length > options.maxArrayLength) {
    result.push(`[truncated ${String(items.length - options.maxArrayLength)} items]`)
  }
  return result
}

function sanitizeObject(
  object: object,
  depth: number,
  seen: WeakSet<object>,
  options: Required<SanitizeOptions>
): Record<string, unknown> {
  const result: Record<string, unknown> = {}
  for (const [entryKey, entryValue] of Object.entries(object)) {
    result[entryKey] = sanitizeValue(entryValue, depth + 1, seen, options, entryKey)
  }
  return result
}

const UNHANDLED = Symbol('unhandled')

function sanitizePrimitive(current: unknown, options: Required<SanitizeOptions>): unknown {
  if (current === null) return null
  switch (typeof current) {
    case 'string':
      return sanitizeString(current, options.maxStringLength)
    case 'number':
      return Number.isFinite(current) ? current : String(current)
    case 'boolean':
      return current
    case 'undefined':
      return '[undefined]'
    case 'bigint':
    case 'symbol':
      return sanitizeString(current.toString(), options.maxStringLength)
    case 'function':
      return current.name.length > 0 ? `[function ${current.name}]` : '[function]'
    default:
      return UNHANDLED
  }
}

function sanitizeSpecialObject(current: object, options: Required<SanitizeOptions>): unknown {
  if (current instanceof Error) return sanitizeError(current, options)
  if (current instanceof Date) return current.toISOString()
  if (current instanceof RegExp) return String(current)
  return UNHANDLED
}

function sanitizeValue(
  current: unknown,
  depth: number,
  seen: WeakSet<object>,
  options: Required<SanitizeOptions>,
  key?: string
): unknown {
  if (key !== undefined && isSensitiveKey(key)) return '[redacted]'
  const primitive = sanitizePrimitive(current, options)
  if (primitive !== UNHANDLED) return primitive
  if (typeof current !== 'object' || current === null) return '[unhandled]'
  const special = sanitizeSpecialObject(current, options)
  if (special !== UNHANDLED) return special
  if (depth > options.maxDepth) return '[max-depth]'
  if (seen.has(current)) return '[circular]'
  seen.add(current)
  try {
    return Array.isArray(current)
      ? sanitizeArray(current, depth, seen, options)
      : sanitizeObject(current, depth, seen, options)
  } finally {
    seen.delete(current)
  }
}

/**
 * Produces a JSON-safe, secret-redacted copy of trace data.
 *
 * Keys containing token/authorization/secret/password/cookie/credential/api-key
 * are replaced with `[redacted]`; long strings, large arrays and deep objects are
 * bounded so artifacts stay reviewable.
 */
export function sanitizeArtifactValue(value: unknown, options: SanitizeOptions = {}): unknown {
  const resolved: Required<SanitizeOptions> = {
    maxDepth: options.maxDepth ?? OUTPUT_DEFAULTS.maxDepth,
    maxArrayLength: options.maxArrayLength ?? OUTPUT_DEFAULTS.maxArrayLength,
    maxStringLength: options.maxStringLength ?? OUTPUT_DEFAULTS.maxStringLength
  }
  return sanitizeValue(value, 0, new WeakSet<object>(), resolved)
}

function attemptStatus(failed: boolean, skipped: boolean): 'failed' | 'skipped' | 'passed' {
  if (failed) return 'failed'
  if (skipped) return 'skipped'
  return 'passed'
}

function sanitizeErrorSummary(error: unknown): unknown {
  if (error instanceof Error) {
    return sanitizeArtifactValue({name: error.name, message: error.message, stack: error.stack})
  }
  return sanitizeArtifactValue(error)
}

/** One event in the per-test trace. */
export interface TraceEvent {
  ts: string
  type: 'event' | 'step' | 'assert' | 'gap' | 'screenshot'
  name: string
  status: 'info' | 'pass' | 'fail'
  durationMs?: number
  data?: unknown
}

/** A capability or environment gap observed while running a scenario. */
export interface GapRecord {
  area: string
  reason: string
  data?: unknown
}

/** Metadata describing the real host used by a test. */
export interface HostArtifactInfo {
  contract: string
  hostVersion: string
  platform: string
  capabilities: Record<string, boolean>
  frontend: {kind: string; capabilities: readonly string[]}
  executable?: string
}

/** Saved screenshot metadata. */
export interface ScreenshotArtifact {
  name: string
  path: string
  bytes: number
  sha256: string
  target?: Record<string, unknown>
}

/** Initialization for {@link createArtifacts}. */
export interface ArtifactInit {
  testName: string
  testFile?: string
  rootDir?: string
  runId?: string
}

/** Step options for {@link ArtifactRecorder.step}. */
export interface StepOptions<T> {
  details?: unknown
  summarize?: (result: T) => unknown
}

function trimHyphens(value: string): string {
  let start = 0
  let end = value.length
  while (start < end && value.charAt(start) === '-') start += 1
  while (end > start && value.charAt(end - 1) === '-') end -= 1
  return value.slice(start, end)
}

function slugify(value: string): string {
  const slug = trimHyphens(value.toLowerCase().replace(/[^a-z0-9]+/gu, '-')).slice(0, 72)
  return slug.length > 0 ? slug : 'test'
}

function normalizeFileForDisplay(file: string | undefined): string | undefined {
  if (file === undefined || file.length === 0) return undefined
  const absolute = resolve(file)
  const rel = relative(process.cwd(), absolute)
  if (rel.length > 0 && !rel.startsWith('..')) return rel.split(sep).join('/')
  return absolute.split(/[\\/]/u).pop()
}

function shellQuote(value: string): string {
  if (process.platform === 'win32') return `"${value.replaceAll('"', '\\"')}"`
  return `'${value.replaceAll("'", "'\\''")}'`
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
}

/**
 * Builds a copyable single-test reproduction command for a Vitest e2e spec.
 */
export function buildReproCommand(testFile: string, testName: string): string {
  const pattern = `^${escapeRegExp(testName)}$`
  return `pnpm exec vitest run --project e2e ${shellQuote(testFile)} -t ${shellQuote(pattern)}`
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/gu, '-')
}

function defaultRootDir(): string {
  const configured = process.env.BILIMUSIC_E2E_ARTIFACTS_DIR?.trim()
  return configured !== undefined && configured.length > 0 ? configured : '.local/e2e-artifacts'
}

function defaultRunId(): string {
  const configured = process.env.BILIMUSIC_E2E_RUN_ID?.trim()
  return configured !== undefined && configured.length > 0 ? configured : timestamp()
}

/**
 * Per-test artifact recorder writing trace.ndjson, logs.txt, result.json and
 * screenshots into an isolated directory under `.local/e2e-artifacts` (ignored
 * by git) unless configured otherwise.
 */
export class ArtifactRecorder {
  readonly directory: string
  readonly displayDirectory: string
  private readonly testName: string
  private readonly displayFile: string | undefined
  private readonly events: TraceEvent[] = []
  private readonly gaps: GapRecord[] = []
  private readonly screenshots: ScreenshotArtifact[] = []
  private hostInfo: HostArtifactInfo | undefined
  private failureErrors: unknown[] = []
  private failed = false
  private skipped = false

  private constructor(init: ArtifactInit, directory: string) {
    this.directory = directory
    this.testName = init.testName
    this.displayFile = normalizeFileForDisplay(init.testFile)
    const rel = relative(process.cwd(), directory)
    this.displayDirectory = rel.length > 0 && !rel.startsWith('..') ? rel.split(sep).join('/') : directory
  }

  /** Creates a recorder and its artifact directory. */
  static async create(init: ArtifactInit): Promise<ArtifactRecorder> {
    attemptCounter += 1
    const root = resolve(resolveRootDir(init.rootDir))
    const runId = init.runId ?? defaultRunId()
    const suffix = randomBytes(2).toString('hex')
    const name = `${slugify(init.testName)}-${String(process.pid)}-${String(attemptCounter)}-${suffix}`
    const directory = join(root, slugify(runId), name)
    await mkdir(directory, {recursive: true})
    return new ArtifactRecorder(init, directory)
  }

  /** Records a free-form event. */
  event(name: string, data?: unknown): void {
    this.push({type: 'event', name, status: 'info', ...(data === undefined ? {} : {data: sanitizeArtifactValue(data)})})
  }

  /** Records a capability/environment gap once per area and reason. */
  gap(area: string, reason: string, data?: unknown): void {
    if (this.gaps.some(item => item.area === area && item.reason === reason)) return
    const record: GapRecord = {
      area,
      reason,
      ...(data === undefined ? {} : {data: sanitizeArtifactValue(data)})
    }
    this.gaps.push(record)
    this.push({type: 'gap', name: area, status: 'info', data: sanitizeArtifactValue(record)})
  }

  /** Traces a timed operation and its sanitized result summary. */
  async step<T>(name: string, run: () => Promise<T> | T, options: StepOptions<T> = {}): Promise<T> {
    const started = Date.now()
    try {
      const result = await run()
      const summary = options.summarize === undefined ? undefined : options.summarize(result)
      this.push({
        type: 'step',
        name,
        status: 'pass',
        durationMs: Date.now() - started,
        ...(options.details === undefined && summary === undefined
          ? {}
          : {
              data: sanitizeArtifactValue({
                ...(options.details === undefined ? {} : {input: options.details}),
                ...(summary === undefined ? {} : {result: summary})
              })
            })
      })
      return result
    } catch (error) {
      this.push({
        type: 'step',
        name,
        status: 'fail',
        durationMs: Date.now() - started,
        data: sanitizeArtifactValue({
          ...(options.details === undefined ? {} : {input: options.details}),
          error: sanitizeErrorSummary(error)
        })
      })
      throw error
    }
  }

  /** Traces a locator-style assertion together with its last observed value. */
  async assertion<T>(name: string, run: () => Promise<T>, observed?: () => unknown): Promise<T> {
    const started = Date.now()
    try {
      const result = await run()
      const value = observed === undefined ? undefined : observed()
      this.push({
        type: 'assert',
        name,
        status: 'pass',
        durationMs: Date.now() - started,
        ...(value === undefined ? {} : {data: sanitizeArtifactValue({observed: value})})
      })
      return result
    } catch (error) {
      const value = observed === undefined ? undefined : observed()
      this.push({
        type: 'assert',
        name,
        status: 'fail',
        durationMs: Date.now() - started,
        data: sanitizeArtifactValue({
          ...(value === undefined ? {} : {observed: value}),
          error: sanitizeErrorSummary(error)
        })
      })
      throw error
    }
  }

  /** Stores host identity/capabilities and registers capability gaps. */
  setHostInfo(info: HostArtifactInfo): void {
    this.hostInfo = info
    const capabilities = info.capabilities
    if (capabilities.executablePlugins !== true) {
      this.gap(
        'plugin-runtime-execution',
        'hello.capabilities.executablePlugins is false; the minimal host does not start plugin workers for business execution'
      )
    }
    if (capabilities.eval !== true) {
      this.gap(
        'plugin-business',
        'hello.capabilities.eval is false; plugin business probes cannot run through session.eval'
      )
    }
    if (capabilities.frontendCdp !== true || info.frontend.kind !== 'cdp') {
      this.gap(
        'plugin-ui-cdp',
        `hello reports frontend.kind=${JSON.stringify(info.frontend.kind)} and frontendCdp=${String(capabilities.frontendCdp)}; frontend UI/CDP assertions are unavailable`
      )
    }
    this.event('host.hello', info)
  }

  /** Marks the attempt as failed and stores sanitized error summaries. */
  markFailed(errors: readonly unknown[] = []): void {
    this.failed = true
    for (const error of errors) {
      this.failureErrors.push(sanitizeErrorSummary(error))
    }
  }

  /** Marks a dynamically skipped scenario. */
  markSkipped(): void {
    this.skipped = true
  }

  /** Saves a real screenshot buffer as an artifact. */
  async recordScreenshot(
    name: string,
    bytes: Uint8Array,
    metadata: {target?: Record<string, unknown>} = {}
  ): Promise<ScreenshotArtifact> {
    const safeName = slugify(name)
    const filePath = join(this.directory, `${safeName}.png`)
    await writeFile(filePath, bytes)
    const artifact: ScreenshotArtifact = {
      name,
      path: `${safeName}.png`,
      bytes: bytes.byteLength,
      sha256: createHash('sha256').update(bytes).digest('hex'),
      ...(metadata.target === undefined
        ? {}
        : {target: sanitizeArtifactValue(metadata.target) as Record<string, unknown>})
    }
    this.screenshots.push(artifact)
    this.push({type: 'screenshot', name, status: 'pass', data: artifact})
    return artifact
  }

  /** Whether this attempt failed. */
  get hasFailed(): boolean {
    return this.failed
  }

  private push(event: Omit<TraceEvent, 'ts'>): void {
    this.events.push({ts: new Date().toISOString(), ...event})
  }

  private logLines(): string[] {
    const lines: string[] = []
    for (const event of this.events) {
      const duration = event.durationMs === undefined ? '' : ` (${String(event.durationMs)}ms)`
      const data = event.data === undefined ? '' : ` ${JSON.stringify(event.data)}`
      lines.push(`[${event.ts}] ${event.type} ${event.name} ${event.status}${duration}${data}`)
    }
    for (const error of this.failureErrors) {
      lines.push(`[error] ${JSON.stringify(error)}`)
    }
    return lines
  }

  /** Writes trace.ndjson, logs.txt and result.json for this attempt. */
  async finish(): Promise<void> {
    const status = attemptStatus(this.failed, this.skipped)
    const repro = this.displayFile === undefined ? undefined : buildReproCommand(this.displayFile, this.testName)
    const result = {
      test: this.testName,
      file: this.displayFile,
      status,
      artifacts: {
        trace: 'trace.ndjson',
        logs: 'logs.txt',
        result: 'result.json',
        ...(this.screenshots.length === 0
          ? {}
          : {
              screenshots: this.screenshots.map(item => ({
                name: item.name,
                path: item.path,
                bytes: item.bytes,
                sha256: item.sha256
              }))
            })
      },
      ...(repro === undefined ? {} : {repro}),
      ...(this.hostInfo === undefined ? {} : {host: this.hostInfo}),
      gaps: this.gaps,
      ...(this.failureErrors.length === 0 ? {} : {errors: this.failureErrors})
    }
    const traceText = this.events.map(event => JSON.stringify(event)).join('\n')
    const trace = traceText.length > 0 ? `${traceText}\n` : ''
    const logs = `${this.logLines().join('\n')}\n`
    await Promise.all([
      writeFile(join(this.directory, 'trace.ndjson'), trace, 'utf8'),
      writeFile(join(this.directory, 'logs.txt'), logs, 'utf8'),
      writeFile(join(this.directory, 'result.json'), `${JSON.stringify(result, null, 2)}\n`, 'utf8')
    ])
  }
}

function resolveRootDir(rootOverride: string | undefined): string {
  return rootOverride ?? defaultRootDir()
}
