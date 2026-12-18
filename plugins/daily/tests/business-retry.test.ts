import {describe, expect, it} from 'vitest'
import {
  AUTO_MATCH_INTERVAL_MS,
  MATCH_RETRY_CEILING_MS,
  MATCH_RETRY_FLOOR_MS,
  REFRESH_COOLDOWN_MS,
  autoMatchDelay,
  isWaitingForRetry,
  matchRetryAt,
  refreshCooldownUntil,
  retryRemainingMs
} from '../src/business/retry.ts'

describe('business retry policy', () => {
  const now = Date.UTC(2026, 11, 16, 1, 30)

  it('keeps the retry floor and honours a later server timestamp', () => {
    expect(matchRetryAt(now)).toBe(now + MATCH_RETRY_FLOOR_MS)
    expect(matchRetryAt(now, now + 120_000)).toBe(now + 120_000)
  })

  it('caps server timestamps at ten minutes and ignores invalid values', () => {
    expect(matchRetryAt(now, now + 100_000_000)).toBe(now + MATCH_RETRY_CEILING_MS)
    expect(matchRetryAt(now, now + 1_000)).toBe(now + MATCH_RETRY_FLOOR_MS)
    expect(matchRetryAt(now, Number.NaN)).toBe(now + MATCH_RETRY_FLOOR_MS)
    expect(matchRetryAt(now, -1)).toBe(now + MATCH_RETRY_FLOOR_MS)
  })

  it('computes remaining time and wait state from fixed timestamps', () => {
    const retryAt = now + 90_000
    expect(retryRemainingMs(now, retryAt)).toBe(90_000)
    expect(retryRemainingMs(retryAt + 1, retryAt)).toBe(0)
    expect(isWaitingForRetry(now, retryAt)).toBe(true)
    expect(isWaitingForRetry(retryAt, retryAt)).toBe(false)
  })

  it('mirrors the WebView scheduler delay with a ten-minute ceiling', () => {
    expect(autoMatchDelay(now)).toBe(AUTO_MATCH_INTERVAL_MS)
    expect(autoMatchDelay(now, now + 120_000)).toBe(120_000)
    expect(autoMatchDelay(now, now + 100_000_000)).toBe(600_000)
    expect(autoMatchDelay(now, now - 1_000)).toBe(AUTO_MATCH_INTERVAL_MS)
    expect(autoMatchDelay(now, now + 2_000, 5_000)).toBe(5_000)
  })

  it('uses a fixed refresh cooldown window', () => {
    expect(refreshCooldownUntil(now)).toBe(now + REFRESH_COOLDOWN_MS)
  })
})
