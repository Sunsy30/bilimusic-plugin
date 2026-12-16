import type {ConnectStateProps} from '../../../business/props.ts'
import {connectStateProps} from '../../../business/props.ts'
import type {DailyViewState} from '../../../viewState.ts'

export type ConnectStateModel = ConnectStateProps

export function connectStateModel(state: DailyViewState): ConnectStateModel {
  return connectStateProps(state)
}
