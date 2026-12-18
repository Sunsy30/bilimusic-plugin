import type {MatchBadgeProps, MatchRowState} from '../../../business/match.ts'
import {matchBadge} from '../../../business/match.ts'
import type {DailySongRowProps, TrackSectionProps} from '../../../business/props.ts'
import {dailySongRowProps, trackSectionProps} from '../../../business/props.ts'
import type {DailyRowView, DailyViewState} from '../../../viewState.ts'

export type TrackSectionModel = TrackSectionProps
export type SongRowModel = DailySongRowProps
export type MatchBadgeModel = MatchBadgeProps

export function trackSectionModel(state: DailyViewState, currentSongId?: string): TrackSectionModel {
  return trackSectionProps(state, currentSongId)
}

export function songRowModel(row: DailyRowView, index: number, current = false): SongRowModel {
  return dailySongRowProps(row, index, current)
}

export function matchBadgeModel(row: MatchRowState): MatchBadgeModel {
  return matchBadge(row)
}
