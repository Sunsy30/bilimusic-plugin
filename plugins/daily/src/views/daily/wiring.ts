import type {DailyActionName} from '../../business/actions.ts'
import type {MatchBadgeProps} from '../../business/match.ts'
import type {ButtonProps, MenuItemProps, NoticeBarProps} from '../../business/props.ts'
import type {DailyTone} from '../../viewState.ts'
import {noticeBarButtons} from './components/notice-bar.ts'

/** Host icon slots approved by the standard UI contract for the aliases used by this plugin. */
export const HOST_ICON_SLOTS = {
  calendar: 'calendar-days',
  check: 'check',
  clock: 'clock',
  close: 'x',
  down: 'chevron-down',
  list: 'list-music',
  more: 'more-horizontal',
  music: 'music',
  play: 'play',
  plus: 'plus',
  refresh: 'refresh',
  repeat: 'repeat'
} as const

export type HostIconAlias = keyof typeof HOST_ICON_SLOTS
export type HostIconId = (typeof HOST_ICON_SLOTS)[HostIconAlias]
export type HostIconReference = {kind: 'host'; id: HostIconId}

/** Maps a business icon alias to a host icon reference; unknown aliases never reach the host. */
export function hostIcon(alias: string): HostIconReference {
  const id = Object.hasOwn(HOST_ICON_SLOTS, alias) ? HOST_ICON_SLOTS[alias as HostIconAlias] : undefined
  if (id === undefined) throw new Error(`Unknown host icon alias: ${alias}`)
  return {kind: 'host', id}
}

export type BadgeTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'info'

const BADGE_TONES: Record<DailyTone, BadgeTone> = {
  primary: 'neutral',
  secondary: 'neutral',
  accent: 'accent',
  danger: 'danger'
}

export function badgeTone(tone: DailyTone): BadgeTone {
  return BADGE_TONES[tone]
}

export type BadgeViewProps = {
  label: string
  tone: BadgeTone
  icon?: HostIconReference
}

export function matchBadgeView(match: MatchBadgeProps): BadgeViewProps {
  return {
    label: match.label,
    tone: badgeTone(match.tone),
    ...(match.icon === null ? {} : {icon: hostIcon(match.icon)})
  }
}

export function matchVideoTitle(match: MatchBadgeProps): string | undefined {
  return match.hasVideoTitle ? match.videoTitle : undefined
}

export type NoticeTone = 'info' | 'success' | 'warning' | 'error'

export function noticeTone(tone: NoticeBarProps['tone']): NoticeTone {
  return tone === 'alert' ? 'error' : 'info'
}

export type NoticeButtonView = {
  id: 'retry' | 'confirm' | 'keep'
  label: string
  tone: 'secondary' | 'danger'
  disabled: boolean
  action: DailyActionName
  payload?: unknown
}

function noticeButton(id: NoticeButtonView['id'], button: ButtonProps): NoticeButtonView {
  const label = button.label ?? button.accessibilityLabel ?? button.title
  if (label === undefined || label.length === 0) throw new Error(`Notice button ${id} has no visible label`)
  return {
    id,
    label,
    tone: button.tone === 'danger' ? 'danger' : 'secondary',
    disabled: button.disabled,
    action: button.action,
    ...(button.payload === undefined ? {} : {payload: button.payload})
  }
}

/** Notice action buttons in legacy slot order, rendered outside the host status message area. */
export function noticeButtons(model: NoticeBarProps): NoticeButtonView[] {
  const buttons = noticeBarButtons(model)
  const ids: NoticeButtonView['id'][] = []
  if (model.retryButton) ids.push('retry')
  if (model.confirmButton) ids.push('confirm')
  if (model.keepButton) ids.push('keep')
  return buttons.map((button, index) => noticeButton(ids[index]!, button))
}

export type NoticeViewProps = {
  tone: NoticeTone
  message: string
  buttons: NoticeButtonView[]
}

export function noticeView(model: NoticeBarProps): NoticeViewProps | undefined {
  if (!model.visible) return undefined
  return {tone: noticeTone(model.tone), message: model.message, buttons: noticeButtons(model)}
}

export type TextViewProps = {
  value: string
  variant?: 'display' | 'heading' | 'title' | 'body' | 'label' | 'caption' | 'eyebrow'
  tone?: 'primary' | 'secondary' | 'accent' | 'danger'
  weight?: 'normal' | 'medium' | 'semibold' | 'bold'
  align?: 'start' | 'center' | 'end'
  lines?: number
  nowrap?: boolean
  headingLevel?: 2 | 3 | 4
  semantic?: 'time'
  accessibleLabel?: string
}

/** Copies only contract-supported Text props and drops options the host would reject. */
export function textProps(options: TextViewProps): TextViewProps {
  const result: TextViewProps = {value: options.value}
  if (options.variant !== undefined) result.variant = options.variant
  if (options.tone !== undefined) result.tone = options.tone
  if (options.weight !== undefined) result.weight = options.weight
  if (options.align !== undefined) result.align = options.align
  if (options.lines !== undefined && options.lines > 0) result.lines = options.lines
  if (options.nowrap === true) result.nowrap = true
  if (options.semantic === 'time') {
    result.semantic = 'time'
  } else if (options.headingLevel !== undefined) {
    result.headingLevel = options.headingLevel
  }
  if (options.accessibleLabel !== undefined && options.accessibleLabel.length > 0)
    result.accessibleLabel = options.accessibleLabel
  return result
}

export type SurfaceVariant = 'plain' | 'card' | 'group' | 'featured' | 'inset' | 'accent'
export type SurfacePadding = 'none' | 'small' | 'medium' | 'large'
export type SurfaceViewProps = {variant: SurfaceVariant; padding: SurfacePadding}

export function surfaceProps(variant: SurfaceVariant, padding: SurfacePadding): SurfaceViewProps {
  return {variant, padding}
}

export type ButtonViewProps = {
  label: string
  icon?: HostIconReference
  disabled?: boolean
  tone?: 'primary' | 'secondary' | 'accent' | 'danger'
}

export const REPLACE_BUTTON_LABEL = '更换'

export function buttonView(button: ButtonProps, label?: string): ButtonViewProps {
  const visibleLabel = label ?? button.label ?? button.accessibilityLabel ?? button.title
  if (visibleLabel === undefined || visibleLabel.length === 0) throw new Error('Button has no visible label')
  return {
    label: visibleLabel,
    ...(button.icon === undefined ? {} : {icon: hostIcon(button.icon)}),
    disabled: button.disabled,
    ...(button.tone === undefined ? {} : {tone: button.tone})
  }
}

export type MenuViewItem = {
  id: string
  label: string
  icon?: HostIconReference
  disabled: boolean
}

export function menuViewItems(items: readonly MenuItemProps[]): MenuViewItem[] {
  return items.map(item => ({
    id: item.id,
    label: item.label,
    ...(item.icon === undefined ? {} : {icon: hostIcon(item.icon)}),
    disabled: item.disabled
  }))
}
