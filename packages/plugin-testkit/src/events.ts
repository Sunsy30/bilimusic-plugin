import type {Cleanup, Event, EventSubscriber} from '@bilimusic/plugin-sdk'

type Handler = (event: Event<unknown>) => void | Promise<void>

/**
 * Minimal typed event bus with the same subscribe/emit shape as the SDK's
 * `on` namespaces.
 */
export class EventBus<Events> {
  private sequence = 0
  private readonly handlers = new Map<string, Set<Handler>>()
  private readonly now: () => number

  constructor(now: () => number) {
    this.now = now
  }

  on: EventSubscriber<Events> = <Name extends Extract<keyof Events, string>>(
    name: Name,
    handler: (event: Event<Events[Name]>) => void | Promise<void>
  ): Cleanup => {
    let set = this.handlers.get(name)
    if (set === undefined) {
      set = new Set()
      this.handlers.set(name, set)
    }
    set.add(handler as Handler)
    return () => {
      set.delete(handler as Handler)
    }
  }

  emit<Name extends Extract<keyof Events, string>>(name: Name, value: Events[Name]): void {
    this.sequence += 1
    const event: Event<Events[Name]> = {sequence: this.sequence, atMs: this.now(), value}
    for (const handler of this.handlers.get(name) ?? []) {
      const result = handler(event)
      if (result instanceof Promise) result.catch(() => undefined)
    }
  }
}
