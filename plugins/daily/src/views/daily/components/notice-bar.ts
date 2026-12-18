import type {ButtonProps, NoticeBarProps} from '../../../business/props.ts'
import {noticeBarProps} from '../../../business/props.ts'
import type {DailyViewState} from '../../../viewState.ts'

export type NoticeBarModel = NoticeBarProps

export function noticeBarModel(state: DailyViewState): NoticeBarModel {
  return noticeBarProps(state.notice)
}

/** Buttons to render in slot order; absent optional actions are omitted. */
export function noticeBarButtons(model: NoticeBarModel): ButtonProps[] {
  const buttons: ButtonProps[] = []
  if (model.retryButton) buttons.push(model.retryButton)
  if (model.confirmButton) buttons.push(model.confirmButton)
  if (model.keepButton) buttons.push(model.keepButton)
  return buttons
}
