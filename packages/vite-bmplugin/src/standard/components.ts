import {STANDARD_COMPONENTS} from '@bilimusic/plugin-sdk/contract'
import {fail} from '../errors.js'
import {assertUnique, expectArray, expectString} from '../validation.js'

/** Canonical host component name accepted by a standard view manifest. */
export type HostComponentName = keyof typeof STANDARD_COMPONENTS

/** Canonical host component names accepted by a standard view manifest. */
export const HOST_COMPONENT_NAMES = Object.keys(STANDARD_COMPONENTS) as HostComponentName[]

const hostComponentNames = new Set<string>(HOST_COMPONENT_NAMES)
const hostComponentMarker = Symbol.for('bilimusic.host-component')

function isHostComponentName(value: string): value is HostComponentName {
  return hostComponentNames.has(value)
}

/** Resolves a component object or canonical name to its manifest name. */
export function normalizeStandardComponent(value: unknown, label: string): HostComponentName {
  if (typeof value === 'string') {
    expectString(value, label, 64)
    if (!isHostComponentName(value)) fail(`${label} is not a host component: ${value}`)
    return value
  }
  if (typeof value === 'function') {
    const marked = (value as unknown as Record<symbol, unknown>)[hostComponentMarker]
    if (typeof marked === 'string' && isHostComponentName(marked)) return marked
    const displayName = (value as unknown as {displayName?: unknown}).displayName
    if (typeof displayName === 'string' && isHostComponentName(displayName)) return displayName
    fail(`${label} is not a host component; import it from @bilimusic/plugin-ui/preact`)
  }
  fail(`${label} must be a host component or its canonical name`)
}

/** Normalizes a non-empty component list and removes duplicates. */
export function normalizeStandardComponents(value: unknown, label: string): HostComponentName[] {
  const components = expectArray(value, label).map((item, index) =>
    normalizeStandardComponent(item, `${label}[${index}]`)
  )
  if (components.length === 0) fail(`${label} must not be empty`)
  if (components.length > HOST_COMPONENT_NAMES.length)
    fail(`${label} must contain at most ${HOST_COMPONENT_NAMES.length} components`)
  assertUnique(components, label)
  return components
}
