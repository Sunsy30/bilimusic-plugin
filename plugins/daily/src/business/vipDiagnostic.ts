import type {DailyAccountStatus} from '../viewState.ts'

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function booleanValue(value: unknown): boolean | undefined {
  return typeof value === 'boolean' ? value : undefined
}

export type DailyDiagnosticSummary = {total: number; marked: number}

/**
 * Interprets only the approved account-entitlement leaf projection. Raw
 * profile/rights objects never leave this module.
 */
export function accountEntitlementStatus(data: unknown): DailyAccountStatus {
  const profile = asRecord(asRecord(data).profile)
  const vipType = finiteNumber(profile.vipType)
  const rights = asRecord(profile.vipRights)
  const values = [
    booleanValue(asRecord(rights.associator).rights),
    booleanValue(asRecord(rights.musicPackage).rights),
    booleanValue(asRecord(rights.redplus).rights)
  ].filter((value): value is boolean => value !== undefined)
  if (vipType === undefined && values.length === 0) return 'unknown'
  return (vipType !== undefined && vipType > 0) || values.some(Boolean) ? 'active' : 'inactive'
}

/**
 * Counts songs carrying the approved VIP fee marker from the diagnostic
 * projection, without retaining song metadata or raw responses.
 */
export function dailySongsDiagnosticSummary(data: unknown): DailyDiagnosticSummary | null {
  const dailySongs = asRecord(asRecord(data).data).dailySongs
  if (!Array.isArray(dailySongs)) return null
  let marked = 0
  for (const item of dailySongs) {
    const song = asRecord(item)
    if (song.fee === 1 || asRecord(song.privilege).fee === 1) marked += 1
  }
  return {total: dailySongs.length, marked}
}
