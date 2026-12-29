import {readFile, readdir} from 'node:fs/promises'
import {join} from 'node:path'
import type {ReadyRecord} from './contract.js'
import {TestbedError} from './errors.js'
import {isLiveReadyRecord, parseReadyRecord, readReadyFile} from './ready.js'
import type {TestbedEnv} from './types.js'
import {parseLoopbackEndpoint} from './ws.js'

/** Resolved connection target for a testbed instance. */
export interface ResolvedEndpoint {
  mode: 'attach' | 'spawn'
  ws?: string
  tokenFile?: string
  readyFile?: string
  record?: ReadyRecord
}

const MAX_INSTANCE_FILES = 128
const DISCOVERY_HEALTH_TIMEOUT_MS = 1000

async function instanceDirectoryRecords(directory: string): Promise<ReadyRecord[]> {
  let names: string[]
  try {
    const entries = await readdir(directory, {withFileTypes: true})
    names = entries
      .filter(entry => entry.isFile() && entry.name.endsWith('.json'))
      .map(entry => entry.name)
      .sort((left, right) => left.localeCompare(right))
      .slice(0, MAX_INSTANCE_FILES)
  } catch {
    return []
  }
  const live: ReadyRecord[] = []
  for (const name of names) {
    let record: ReadyRecord
    try {
      const text = await readFile(join(directory, name), 'utf8')
      record = parseReadyRecord(text)
    } catch {
      continue
    }
    if (await isLiveReadyRecord(record, DISCOVERY_HEALTH_TIMEOUT_MS)) live.push(record)
  }
  return live
}

/**
 * Temporary run-directory discovery. The host does not write
 * `instances/<instanceId>.json` yet; align with it once landed.
 */
export async function discoverInstances(env: TestbedEnv): Promise<ReadyRecord[]> {
  const candidates: string[] = []
  if (typeof env.runDir === 'string' && env.runDir.length > 0) {
    candidates.push(join(env.runDir, 'instances'))
  }
  if (typeof env.dataDir === 'string' && env.dataDir.length > 0) {
    candidates.push(join(env.dataDir, 'run', 'instances'))
  }
  const byId = new Map<string, ReadyRecord>()
  for (const directory of candidates) {
    const records = await instanceDirectoryRecords(directory)
    for (const record of records) {
      if (!byId.has(record.instanceId)) byId.set(record.instanceId, record)
    }
  }
  return [...byId.values()].sort((left, right) => left.instanceId.localeCompare(right.instanceId))
}

function attachFromRecord(record: ReadyRecord, readyFile?: string): ResolvedEndpoint {
  parseLoopbackEndpoint(record.ws)
  return {
    mode: 'attach',
    ws: record.ws,
    tokenFile: record.tokenFile,
    ...(readyFile === undefined ? {} : {readyFile}),
    record
  }
}

/** Resolves the connection layer according to the documented precedence. */
export async function resolveEndpoint(env: TestbedEnv, explicit: TestbedEnv['endpoint']): Promise<ResolvedEndpoint> {
  const selected = explicit ?? env.endpoint ?? 'auto'
  if (selected === 'spawn') return {mode: 'spawn'}
  if (selected !== 'auto') {
    if ('ws' in selected) {
      parseLoopbackEndpoint(selected.ws)
      return {
        mode: 'attach',
        ws: selected.ws,
        ...(selected.tokenFile === undefined ? {} : {tokenFile: selected.tokenFile})
      }
    }
    const record = await readReadyFile(selected.readyFile)
    return attachFromRecord(record, selected.readyFile)
  }
  const readyFromEnvironment = process.env.BILIMUSIC_PLUGIN_TESTBED_READY_FILE?.trim()
  if (readyFromEnvironment !== undefined && readyFromEnvironment.length > 0) {
    const record = await readReadyFile(readyFromEnvironment)
    return attachFromRecord(record, readyFromEnvironment)
  }
  const instances = await discoverInstances(env)
  if (env.instanceId !== undefined && env.instanceId.length > 0) {
    const match = instances.find(record => record.instanceId === env.instanceId)
    if (match === undefined) {
      throw new TestbedError('instance_not_found', 'no live testbed instance matches the requested instanceId', {
        details: {instanceId: env.instanceId}
      })
    }
    return attachFromRecord(match)
  }
  if (instances.length > 1) {
    throw new TestbedError(
      'instance_ambiguous',
      'multiple live testbed instances are available; pass env.instanceId or an explicit endpoint',
      {details: {instanceIds: instances.map(record => record.instanceId)}}
    )
  }
  const only = instances[0]
  if (only !== undefined) return attachFromRecord(only)
  return {mode: 'spawn'}
}
