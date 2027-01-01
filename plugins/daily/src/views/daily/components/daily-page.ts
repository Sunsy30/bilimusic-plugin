import type {DailyPageProps} from '../../../business/props.ts'
import {dailyPageProps} from '../../../business/props.ts'
import type {DailyViewState} from '../../../viewState.ts'

export type DailyPageMode = 'main' | 'settings' | 'replacement' | 'diagnostic'

export type DailyPageSections = {
  header: boolean
  sources: boolean
  notice: boolean
  connect: boolean
  tracks: boolean
}

export type DailyPageModel = {
  mode: DailyPageMode
  sections: DailyPageSections
  props: DailyPageProps
}

/** Dialogs replace the main page in the same priority order as the legacy WebView. */
export function dailyPageMode(state: DailyViewState): DailyPageMode {
  if (state.settings.open) return 'settings'
  if (state.replacement.open) return 'replacement'
  if (state.diagnostic.open) return 'diagnostic'
  return 'main'
}

export function dailyPageSections(state: DailyViewState): DailyPageSections {
  if (dailyPageMode(state) !== 'main') {
    return {header: false, sources: false, notice: false, connect: false, tracks: false}
  }
  return {
    header: state.showHero,
    sources: state.showSources,
    notice: state.notice.visible,
    connect: state.showConnect,
    tracks: state.showTracks
  }
}

export function dailyPageModel(state: DailyViewState, currentSongId?: string): DailyPageModel {
  return {
    mode: dailyPageMode(state),
    sections: dailyPageSections(state),
    props: dailyPageProps(state, currentSongId)
  }
}
