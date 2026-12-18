/** Pure timing policy for daily matching, refresh cooldowns and retry windows. */

export const MATCH_RETRY_FLOOR_MS = 60_000
export const MATCH_RETRY_CEILING_MS = 600_000
export const REFRESH_COOLDOWN_MS = 60_000
export const AUTO_MATCH_INTERVAL_MS = 700
export const MATCH_ALL_PAUSE_MS = 300
export const MATCH_BUDGET_MS = 30_000
export const MATCH_CONCURRENCY = 3

/**
 * Computes the next automatic-match retry timestamp.
 *
 * The server-provided retry timestamp is honoured when it is later than the
 * floor, but never schedules a retry more than ten minutes after `now`.
 */
export function matchRetryAt(now: number, serverRetryAtMs?: number): number {
  const server =
    typeof serverRetryAtMs === 'number' && Number.isFinite(serverRetryAtMs) && serverRetryAtMs > 0 ? serverRetryAtMs : 0
  return Math.min(now + MATCH_RETRY_CEILING_MS, Math.max(now + MATCH_RETRY_FLOOR_MS, server))
}

export function retryRemainingMs(now: number, retryAt: number): number {
  return Math.max(0, retryAt - now)
}

export function isWaitingForRetry(now: number, retryAt: number): boolean {
  return now < retryAt
}

/** Delay before the next automatic matching tick, mirroring the WebView scheduler. */
export function autoMatchDelay(now: number, retryAt?: number, fallbackMs = AUTO_MATCH_INTERVAL_MS): number {
  if (typeof retryAt !== 'number' || !Number.isFinite(retryAt)) return fallbackMs
  return Math.min(MATCH_RETRY_CEILING_MS, Math.max(fallbackMs, retryAt - now))
}

export function refreshCooldownUntil(now: number): number {
  return now + REFRESH_COOLDOWN_MS
}
