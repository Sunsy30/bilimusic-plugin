import type {Json, PermissionRequest} from './contract.js'
import {expectPlatformList} from './platform.js'
import {
  assertKnownKeys,
  assertUnique,
  expectArray,
  expectBoolean,
  expectRecord,
  expectString,
  fail,
  isRecord
} from './validation.js'

function normalizePermission(value: unknown, label: string): PermissionRequest {
  if (typeof value === 'string') return {name: expectString(value, label, 64)}
  const record = expectRecord(value, label)
  assertKnownKeys(record, ['name', 'required', 'platforms', 'scope'], label)
  const request: PermissionRequest = {name: expectString(record.name, `${label}.name`, 64)}
  if (record.required !== undefined) request.required = expectBoolean(record.required, `${label}.required`)
  if (record.platforms !== undefined) request.platforms = expectPlatformList(record.platforms, `${label}.platforms`)
  if (record.scope !== undefined) {
    if (!isRecord(record.scope)) fail(`${label}.scope must be an object`)
    request.scope = record.scope as Record<string, Json>
  }
  return request
}

export function normalizePermissionRequests(value: unknown, label = 'permissions'): PermissionRequest[] {
  const requests = expectArray(value, label).map((item, index) => normalizePermission(item, `${label}[${index}]`))
  assertUnique(
    requests.map(request => request.name),
    label
  )
  return requests
}
