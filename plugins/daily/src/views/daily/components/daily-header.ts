import type {DailyHeaderProps, MenuProps} from '../../../business/props.ts'
import {dailyHeaderProps} from '../../../business/props.ts'
import type {DailyViewState} from '../../../viewState.ts'

export type DailyHeaderModel = DailyHeaderProps
export type DailyMoreMenuModel = MenuProps

export function dailyHeaderModel(state: DailyViewState): DailyHeaderModel {
  return dailyHeaderProps(state)
}

export function dailyMoreMenuModel(state: DailyViewState): DailyMoreMenuModel {
  return dailyHeaderProps(state).moreMenu
}
