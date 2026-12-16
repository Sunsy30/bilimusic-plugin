import type {DailyActionName} from '../../../business/actions.ts'
import type {MenuItemProps} from '../../../business/props.ts'

export type MenuSelection = {
  action: DailyActionName
  payload?: unknown
}

/**
 * Resolves a host menu selection id to the business action declared on its
 * item. Unknown or disabled items resolve to undefined so stale menu events
 * cannot dispatch unrelated actions.
 */
export function selectMenuItem(items: readonly MenuItemProps[], selectedId: string): MenuSelection | undefined {
  const item = items.find(candidate => candidate.id === selectedId)
  if (!item || item.disabled) return undefined
  return item.payload === undefined ? {action: item.action} : {action: item.action, payload: item.payload}
}
