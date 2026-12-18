import type {SourceSettingsDialogProps} from '../../../business/props.ts'
import {sourceSettingsDialogProps} from '../../../business/props.ts'
import type {DailySettingsView} from '../../../viewState.ts'

export type SourceSettingsDialogModel = SourceSettingsDialogProps

export function sourceSettingsDialogModel(settings: DailySettingsView): SourceSettingsDialogModel {
  return sourceSettingsDialogProps(settings)
}
