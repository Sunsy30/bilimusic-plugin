import {assertKnownKeys, expectEnum, expectLocalId, expectRecord, expectString, fail} from './validation.js'

export interface ViewDefinition {
  kind: 'view'
  id?: string
  title?: string
  presentation?: 'page' | 'panel' | 'dialog'
  entry?: never
}

export type ViewInput = Omit<ViewDefinition, 'kind'>

export function defineView<const Definition extends ViewInput>(
  definition: Definition
): Readonly<Definition & {kind: 'view'}> {
  const view = expectRecord(definition, 'view')
  assertKnownKeys(view, ['id', 'title', 'presentation', 'entry'], 'view')
  if ('entry' in view) fail('view.entry is fixed to index.html next to view.config.ts')
  if (view.id !== undefined) expectLocalId(view.id, 'view.id')
  if (view.title !== undefined) expectString(view.title, 'view.title', 160)
  if (view.presentation !== undefined)
    expectEnum(view.presentation, ['page', 'panel', 'dialog'] as const, 'view.presentation')
  return Object.freeze({kind: 'view', ...definition})
}
