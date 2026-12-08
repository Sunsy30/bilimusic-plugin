import type {Platform} from './contract.js'
import {PLUGIN_PLATFORMS} from './contract.js'
import {assertUnique, expectArray, expectEnum, fail} from './validation.js'

export function expectPlatform(value: unknown, label: string): Platform {
  return expectEnum(value, PLUGIN_PLATFORMS, label)
}

export function expectPlatformList(value: unknown, label: string): Platform[] {
  const platforms = expectArray(value, label).map((item, index) => expectPlatform(item, `${label}[${index}]`))
  if (platforms.length === 0) fail(`${label} must not be empty`)
  assertUnique(platforms, label)
  return platforms
}
