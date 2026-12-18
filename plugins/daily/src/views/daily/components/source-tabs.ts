import type {SourceTabsProps} from '../../../business/props.ts'
import {sourceTabsProps} from '../../../business/props.ts'
import type {DailyViewState} from '../../../viewState.ts'

export type SourceTabsModel = SourceTabsProps

export function sourceTabsModel(state: DailyViewState): SourceTabsModel {
  return sourceTabsProps(state)
}
