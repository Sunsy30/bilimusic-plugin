import http from 'node:http'
import https from 'node:https'
import type {CdpTarget} from './types.js'
import {TestbedError} from '../errors.js'

const MAX_CDP_RESPONSE_BYTES = 8 * 1024 * 1024
const MAX_CDP_TARGETS = 256

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

/** Normalizes one `/json/list` entry into a CDP target. */
export function normalizeCdpTarget(
  value: unknown,
  endpointUrl: string,
  metadata: {pid?: number; socket?: string} = {}
): CdpTarget | undefined {
  if (!isObject(value) || typeof value.id !== 'string' || value.id.length === 0) return undefined
  return {
    ...value,
    id: value.id,
    ...(typeof value.type === 'string' ? {type: value.type} : {}),
    ...(optionalString(value.title) === undefined ? {} : {title: optionalString(value.title)}),
    ...(optionalString(value.url) === undefined ? {} : {url: optionalString(value.url)}),
    ...(optionalString(value.webSocketDebuggerUrl) === undefined
      ? {}
      : {webSocketDebuggerUrl: optionalString(value.webSocketDebuggerUrl)}),
    ...(optionalString(value.description) === undefined ? {} : {description: optionalString(value.description)}),
    endpointUrl,
    ...(metadata.pid === undefined ? {} : {pid: metadata.pid}),
    ...(metadata.socket === undefined ? {} : {socket: metadata.socket})
  }
}

function parseTargets(body: string, endpointUrl: string, metadata: {pid?: number; socket?: string} = {}): CdpTarget[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(body)
  } catch {
    throw new TestbedError('cdp_unavailable', 'CDP endpoint returned invalid JSON')
  }
  if (!Array.isArray(parsed)) throw new TestbedError('cdp_unavailable', 'CDP target list is not an array')
  const targets: CdpTarget[] = []
  for (const entry of parsed.slice(0, MAX_CDP_TARGETS)) {
    const target = normalizeCdpTarget(entry, endpointUrl, metadata)
    if (target !== undefined) targets.push(target)
  }
  return targets
}

function getText(url: URL, timeoutMs: number): Promise<string> {
  const secure = url.protocol === 'https:'
  const transport = secure ? https : http
  return new Promise<string>((resolve, reject) => {
    let settled = false
    const finish = (error: TestbedError | undefined, value?: string): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (error !== undefined) reject(error)
      else resolve(value ?? '')
    }
    const request = transport.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: `${url.pathname.replace(/\/$/u, '')}/json/list`,
        method: 'GET',
        headers: {Connection: 'close'}
      },
      response => {
        if (response.statusCode !== 200) {
          response.resume()
          finish(new TestbedError('cdp_unavailable', 'CDP target endpoint returned an error status'))
          return
        }
        const chunks: Buffer[] = []
        let received = 0
        response.on('data', (chunk: Buffer) => {
          if (received >= MAX_CDP_RESPONSE_BYTES) return
          const slice = chunk.subarray(0, MAX_CDP_RESPONSE_BYTES - received)
          chunks.push(slice)
          received += slice.length
        })
        response.on('end', () => finish(undefined, Buffer.concat(chunks).toString('utf8')))
        response.on('error', () => finish(new TestbedError('cdp_unavailable', 'CDP target endpoint failed')))
      }
    )
    request.on('error', () => finish(new TestbedError('cdp_unavailable', 'CDP target endpoint is unreachable')))
    const timer = setTimeout(() => {
      request.destroy()
      finish(new TestbedError('cdp_unavailable', 'CDP target endpoint timed out'))
    }, timeoutMs)
    request.end()
  })
}

/** Fetches `/json/list` from a local loopback CDP endpoint. */
export async function fetchCdpTargets(
  endpointUrl: string,
  timeoutMs: number,
  metadata: {pid?: number; socket?: string} = {}
): Promise<CdpTarget[]> {
  let url: URL
  try {
    url = new URL(endpointUrl)
  } catch {
    throw new TestbedError('cdp_unavailable', 'CDP endpoint URL is invalid')
  }
  if ((url.protocol !== 'http:' && url.protocol !== 'https:') || !isLoopbackHost(url.hostname)) {
    throw new TestbedError('cdp_unavailable', 'CDP endpoint must be a loopback HTTP URL')
  }
  const base = `${url.protocol}//${url.host}`
  const body = await getText(url, timeoutMs)
  return parseTargets(body, base, metadata)
}

function isLoopbackHost(hostname: string): boolean {
  return hostname === '127.0.0.1' || hostname === 'localhost' || hostname === '[::1]' || hostname === '::1'
}
