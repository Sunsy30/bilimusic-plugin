import type {ActivationEvent} from './contract.js'
import {ACTIVATION_EVENTS, LIMITS} from './contract.js'
import {assertUnique, expectArray, expectEnum, fail} from './validation.js'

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
