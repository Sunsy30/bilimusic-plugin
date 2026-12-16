import type {ProviderArtworkReference} from '../../../business/artwork.ts'
import type {ReplacementDialogProps, ReplacementPartProps, ReplacementResultProps} from '../../../business/props.ts'
import {replacementDialogProps} from '../../../business/props.ts'
import type {DailyReplacementView} from '../../../viewState.ts'

export type ReplaceDialogModel = ReplacementDialogProps
export type ReplaceOriginModel = ReplacementDialogProps['origin']
export type ReplaceSearchBarModel = ReplacementDialogProps['search']
export type ReplaceResultsModel = ReplacementDialogProps['results']
export type ReplaceResultRowModel = ReplacementResultProps
export type ReplacePartsPanelModel = ReplacementPartProps
export type ReplaceFooterModel = ReplacementDialogProps['footer']

export type ReplaceDialogOptions = {
  providerArtwork?: Readonly<Record<number, ProviderArtworkReference>>
}

export function replaceDialogModel(
  replacement: DailyReplacementView,
  options?: ReplaceDialogOptions
): ReplaceDialogModel {
  return replacementDialogProps(replacement, options)
}

export function replaceOriginModel(model: ReplaceDialogModel): ReplaceOriginModel {
  return model.origin
}

export function replaceSearchBarModel(model: ReplaceDialogModel): ReplaceSearchBarModel {
  return model.search
}

export function replaceResultsModel(model: ReplaceDialogModel): ReplaceResultsModel {
  return model.results
}

export function replaceFooterModel(model: ReplaceDialogModel): ReplaceFooterModel {
  return model.footer
}
