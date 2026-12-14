import type {Json, PermissionName} from '@bilimusic/plugin-sdk'

/** Tool risk levels from D-31. */
export type ToolRisk = 'read' | 'write' | 'destructive' | 'external'

/** Confirmation policy from D-31. */
export type ToolConfirm = 'never' | 'always' | 'risk'

/** D-31 tool descriptor shape; registration waits for the MCP SDK surface. */
export interface ToolDescriptor {
  name: string
  title?: string
  description: string
  inputSchema: Record<string, Json>
  outputSchema?: Record<string, Json>
  risk: ToolRisk
  confirm: ToolConfirm
  requiredPermissions: readonly PermissionName[]
}

/** Invalid tool arguments, reported without depending on the SDK. */
export class ToolInputError extends Error {
  readonly field: string

  constructor(field: string, message: string) {
    super(`${field}: ${message}`)
    this.name = 'ToolInputError'
    this.field = field
  }
}

/** Rejects non-object arguments before individual fields are narrowed. */
export function expectArgs(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ToolInputError('args', 'must be an object')
  }
  return value as Record<string, unknown>
}

/** Reads a required non-empty string field. */
export function expectString(record: Record<string, unknown>, field: string): string {
  const value = record[field]
  if (typeof value !== 'string' || value.length === 0) {
    throw new ToolInputError(field, 'must be a non-empty string')
  }
  return value
}

/** Reads an optional integer field without applying a range. */
export function optionalInteger(record: Record<string, unknown>, field: string): number | undefined {
  const value = record[field]
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw new ToolInputError(field, 'must be an integer')
  }
  return value
}

/** Reads a required integer field within an inclusive range. */
export function expectInteger(
  record: Record<string, unknown>,
  field: string,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER
): number {
  const value = optionalInteger(record, field)
  if (value === undefined) throw new ToolInputError(field, 'is required')
  if (value < minimum || value > maximum) {
    throw new ToolInputError(field, `must be between ${String(minimum)} and ${String(maximum)}`)
  }
  return value
}

/** Reads an optional integer field within an inclusive range. */
export function optionalRangedInteger(
  record: Record<string, unknown>,
  field: string,
  minimum: number,
  maximum = Number.MAX_SAFE_INTEGER
): number | undefined {
  const value = optionalInteger(record, field)
  if (value === undefined) return undefined
  if (value < minimum || value > maximum) {
    throw new ToolInputError(field, `must be between ${String(minimum)} and ${String(maximum)}`)
  }
  return value
}
