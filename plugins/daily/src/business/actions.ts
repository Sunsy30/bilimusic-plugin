/**
 * Action payload contract shared by the daily controller, business props and
 * view component models. This module stays free of SDK/controller imports so
 * the view skeleton can type action descriptors without pulling host runtime
 * code into the UI build.
 */
export type DailyActions = {
  selectSource: string
  connect: null
  addSource: null
  playAll: null
  playRow: string
  queueAll: null
  playlistAll: null
  refresh: null
  matchAll: null
  openSettings: null
  settingsInput: string
  settingsSave: string
  settingsClear: null
  settingsRemove: null
  settingsConfirmCancel: null
  settingsConfirmApply: null
  settingsClose: null
  diagnose: null
  diagnosticClose: null
  rowQueue: string
  rowMatch: string
  openReplacement: string
  replacementClose: null
  replacementInput: string
  replacementClear: null
  replacementSearch: string
  replacementMore: null
  replacementResultPreview: number
  replacementResultSelect: number
  replacementPartPreview: number
  replacementPartSelect: number
  retry: null
  confirmEmpty: null
  keep: null
}

export type DailyActionName = keyof DailyActions

export type DailyActionPayload<K extends DailyActionName> = DailyActions[K]

const DAILY_ACTIONS: Readonly<Record<DailyActionName, true>> = {
  selectSource: true,
  connect: true,
  addSource: true,
  playAll: true,
  playRow: true,
  queueAll: true,
  playlistAll: true,
  refresh: true,
  matchAll: true,
  openSettings: true,
  settingsInput: true,
  settingsSave: true,
  settingsClear: true,
  settingsRemove: true,
  settingsConfirmCancel: true,
  settingsConfirmApply: true,
  settingsClose: true,
  diagnose: true,
  diagnosticClose: true,
  rowQueue: true,
  rowMatch: true,
  openReplacement: true,
  replacementClose: true,
  replacementInput: true,
  replacementClear: true,
  replacementSearch: true,
  replacementMore: true,
  replacementResultPreview: true,
  replacementResultSelect: true,
  replacementPartPreview: true,
  replacementPartSelect: true,
  retry: true,
  confirmEmpty: true,
  keep: true
}

/** Runtime guard for action descriptors crossing host event/UI boundaries. */
export function isDailyActionName(value: string): value is DailyActionName {
  return Object.hasOwn(DAILY_ACTIONS, value)
}
