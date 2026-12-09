import type {ActivationEvent} from './contract.js'
import {ACTIVATION_EVENTS, LIMITS} from './contract.js'
import {assertUnique, expectArray, expectEnum, fail} from './validation.js'

/**
 * Declares the activation events for a `src/activation.ts` default export.
 * Activation events wake the plugin from a cold start; runtime subscriptions
 * still belong in `activate()`. The list is deduplicated, limited to
 * `LIMITS.activationEvents` entries, and replaces generated events wholesale
 * in `manifest.contributes.activationEvents`.
 *
 * @example
 * ```ts
 * export default defineActivationEvents(['player.trackChanged', 'library.changed'])
 * ```
 *
 * @throws BmpluginError when an event is unknown, appears twice, or the list
 * exceeds the contract limit.
 */
export function defineActivationEvents<const Events extends readonly ActivationEvent[]>(
  events: Events
): Readonly<Events> {
  const parsed = expectArray(events, 'activation events').map((event, index) =>
    expectEnum(event, ACTIVATION_EVENTS, `activation events[${index}]`)
  )
  if (parsed.length > LIMITS.activationEvents)
    fail(`activation events supports at most ${LIMITS.activationEvents} entries`)
  assertUnique(parsed, 'activation events')
  return Object.freeze([...parsed]) as unknown as Readonly<Events>
}
