import {STANDARD_COMPONENTS} from '@bilimusic/plugin-sdk/contract'
import {GenMapping, addSegment, setSourceContent, toEncodedMap} from '@jridgewell/gen-mapping'
import type {EncodedSourceMap} from '@jridgewell/gen-mapping'
import {parseSync} from 'oxc-parser'
import {fail} from '../errors.js'
import {assertKnownKeys, expectEnum, expectLocalId, expectRecord, expectString} from '../validation.js'

type AstNode = Record<string, unknown>

/** Build-time metadata extracted from a merged `defineStandardView` module. */
export interface StandardViewMetadata {
  id?: string
  title?: string
  presentation?: 'page' | 'panel' | 'dialog'
  registration?: string
  /** Explicit host components from a `components: [...]` array. */
  components?: string[]
  /** True when `components` is true or omitted and the build should auto-discover host components. */
  autoComponents?: true
  fallback?: string
  skeleton?: 'list' | 'detail' | 'grid'
  icon?: {kind: 'host' | 'plugin'; id: string}
}

/** A merged standard view split into manifest metadata and runtime code. */
export interface ExtractedStandardView {
  metadata: StandardViewMetadata
  runtime: string
  /** Maps the assembled runtime back to the merged module, line by line. */
  runtimeMap: EncodedSourceMap
}

const hostComponentNames = new Set(Object.keys(STANDARD_COMPONENTS))
const knownFields = [
  'id',
  'title',
  'presentation',
  'skeleton',
  'icon',
  'registration',
  'components',
  'fallback',
  'ui'
] as const
const defineStandardViewModule = '@bilimusic/vite-bmplugin/view'

const typeScriptExpressions = new Set([
  'TSAsExpression',
  'TSSatisfiesExpression',
  'TSNonNullExpression',
  'TSTypeAssertion',
  'TSInstantiationExpression'
])
const unsupportedDeclarations = new Set(['TSEnumDeclaration', 'TSModuleDeclaration'])
const wrapperExpressions = new Set([...typeScriptExpressions, 'ParenthesizedExpression'])
const nonChildKeys = new Set([
  'type',
  'start',
  'end',
  'range',
  'loc',
  'typeAnnotation',
  'typeParameters',
  'typeArguments',
  'returnType',
  'implements',
  'superTypeArguments'
])

interface ImportBinding {
  module: string
  imported?: string
  namespace?: boolean
  default?: boolean
}

interface ComponentBinding {
  target?: AstNode
  imported?: string
  namespaceObject?: string
}

function isNode(value: unknown): value is AstNode {
  return (
    typeof value === 'object' &&
    value !== null &&
    typeof (value as {type?: unknown}).type === 'string' &&
    typeof (value as {start?: unknown}).start === 'number' &&
    typeof (value as {end?: unknown}).end === 'number'
  )
}

function nodeType(node: AstNode): string {
  return String(node.type)
}

function nodeStart(node: AstNode): number {
  return Number(node.start)
}

function nodeEnd(node: AstNode): number {
  return Number(node.end)
}

function nodeArray(node: AstNode, key: string): AstNode[] {
  const value = node[key]
  return Array.isArray(value) ? value.filter(isNode) : []
}

function childNode(node: AstNode, key: string): AstNode | undefined {
  const value = node[key]
  return isNode(value) ? value : undefined
}

function identifierName(node: AstNode | undefined): string | undefined {
  return node !== undefined && nodeType(node) === 'Identifier' ? String(node.name) : undefined
}

function propertyName(property: AstNode): string | undefined {
  const key = childNode(property, 'key')
  if (key === undefined) return undefined
  if (nodeType(key) === 'Identifier') return String(key.name)
  if (nodeType(key) === 'Literal' && typeof key.value === 'string') return key.value
  return undefined
}

function objectProperty(object: AstNode, name: string): AstNode | undefined {
  for (const property of nodeArray(object, 'properties')) {
    if (nodeType(property) === 'Property' && propertyName(property) === name) return property
  }
  return undefined
}

function propertyValue(property: AstNode): AstNode | undefined {
  return childNode(property, 'value')
}

function unwrap(node: AstNode): AstNode {
  let current = node
  while (wrapperExpressions.has(nodeType(current))) {
    const expression = childNode(current, 'expression')
    if (expression === undefined) break
    current = expression
  }
  return current
}

function languageFor(file: string): 'js' | 'jsx' | 'ts' | 'tsx' {
  if (file.endsWith('.tsx')) return 'tsx'
  if (file.endsWith('.jsx')) return 'jsx'
  if (file.endsWith('.ts')) return 'ts'
  return 'js'
}

function isBound(name: string, scopes: readonly Set<string>[]): boolean {
  return scopes.some(scope => scope.has(name))
}

function bindName(name: string, scopes: readonly Set<string>[]): void {
  scopes[scopes.length - 1]?.add(name)
}

function bindPattern(pattern: AstNode, scopes: Set<string>[], references: Set<string>, usages?: Set<string>): void {
  const type = nodeType(pattern)
  if (type === 'Identifier') {
    bindName(String(pattern.name), scopes)
    return
  }
  if (type === 'ObjectPattern') {
    for (const property of nodeArray(pattern, 'properties')) {
      if (nodeType(property) === 'RestElement') {
        const argument = childNode(property, 'argument')
        if (argument !== undefined) bindPattern(argument, scopes, references, usages)
        continue
      }
      if (property.computed === true) {
        const key = childNode(property, 'key')
        if (key !== undefined) collectReferences(key, scopes, references, usages)
      }
      const value = childNode(property, 'value')
      if (value !== undefined) bindPattern(value, scopes, references, usages)
    }
    return
  }
  if (type === 'ArrayPattern') {
    for (const element of nodeArray(pattern, 'elements')) bindPattern(element, scopes, references, usages)
    return
  }
  if (type === 'AssignmentPattern') {
    const right = childNode(pattern, 'right')
    if (right !== undefined) collectReferences(right, scopes, references, usages)
    const left = childNode(pattern, 'left')
    if (left !== undefined) bindPattern(left, scopes, references, usages)
    return
  }
  if (type === 'RestElement') {
    const argument = childNode(pattern, 'argument')
    if (argument !== undefined) bindPattern(argument, scopes, references, usages)
    return
  }
  if (type === 'TSParameterProperty') {
    const parameter = childNode(pattern, 'parameter')
    if (parameter !== undefined) bindPattern(parameter, scopes, references, usages)
    return
  }
  collectReferences(pattern, scopes, references, usages)
}

function collectDecorators(node: AstNode, scopes: Set<string>[], references: Set<string>, usages?: Set<string>): void {
  for (const decorator of nodeArray(node, 'decorators')) collectReferences(decorator, scopes, references, usages)
}

function collectFunctionReferences(
  node: AstNode,
  scopes: Set<string>[],
  references: Set<string>,
  usages?: Set<string>
): void {
  const id = childNode(node, 'id')
  if (id !== undefined) bindName(String(id.name), scopes)
  scopes.push(new Set())
  if (id !== undefined && nodeType(node) === 'FunctionExpression') bindName(String(id.name), scopes)
  for (const param of nodeArray(node, 'params')) bindPattern(param, scopes, references, usages)
  const body = childNode(node, 'body')
  if (body !== undefined) collectReferences(body, scopes, references, usages)
  scopes.pop()
}

/**
 * Records every identifier the expression reads, excluding non-computed
 * member properties, object keys, labels, type annotations and names bound in
 * an enclosing local scope. Matching the AST avoids the false positives a text
 * search would produce from comments, strings and property names.
 */
function collectReferences(node: AstNode, scopes: Set<string>[], references: Set<string>, usages?: Set<string>): void {
  const type = nodeType(node)
  if (wrapperExpressions.has(type)) {
    const expression = childNode(node, 'expression')
    if (expression !== undefined) collectReferences(expression, scopes, references, usages)
    return
  }
  if (type.startsWith('TS')) return
  switch (type) {
    case 'Identifier':
    case 'JSXIdentifier': {
      const name = String(node.name)
      usages?.add(name)
      if (!isBound(name, scopes)) references.add(name)
      return
    }
    case 'Literal':
    case 'JSXText':
    case 'JSXEmptyExpression':
    case 'ThisExpression':
    case 'Super':
    case 'ImportDeclaration':
    case 'ExportAllDeclaration':
      return
    case 'TemplateLiteral':
      for (const expression of nodeArray(node, 'expressions')) collectReferences(expression, scopes, references, usages)
      return
    case 'ExportNamedDeclaration':
    case 'ExportDefaultDeclaration': {
      const declaration = childNode(node, 'declaration')
      if (declaration !== undefined) collectReferences(declaration, scopes, references, usages)
      return
    }
    case 'VariableDeclaration': {
      for (const declarator of nodeArray(node, 'declarations')) {
        const init = childNode(declarator, 'init')
        if (init !== undefined) collectReferences(init, scopes, references, usages)
        const id = childNode(declarator, 'id')
        if (id !== undefined) bindPattern(id, scopes, references, usages)
      }
      return
    }
    case 'FunctionDeclaration':
    case 'FunctionExpression':
    case 'ArrowFunctionExpression':
      collectFunctionReferences(node, scopes, references, usages)
      return
    case 'ClassDeclaration':
    case 'ClassExpression': {
      collectDecorators(node, scopes, references, usages)
      const id = childNode(node, 'id')
      if (id !== undefined && nodeType(node) === 'ClassDeclaration') bindName(String(id.name), scopes)
      scopes.push(new Set())
      if (id !== undefined && nodeType(node) === 'ClassExpression') bindName(String(id.name), scopes)
      const superClass = childNode(node, 'superClass')
      if (superClass !== undefined) collectReferences(superClass, scopes, references, usages)
      const body = childNode(node, 'body')
      if (body !== undefined) collectReferences(body, scopes, references, usages)
      scopes.pop()
      return
    }
    case 'ForStatement': {
      scopes.push(new Set())
      for (const key of ['init', 'test', 'update', 'body'] as const) {
        const child = childNode(node, key)
        if (child !== undefined) collectReferences(child, scopes, references, usages)
      }
      scopes.pop()
      return
    }
    case 'ForInStatement':
    case 'ForOfStatement': {
      scopes.push(new Set())
      const left = childNode(node, 'left')
      if (left !== undefined) collectReferences(left, scopes, references, usages)
      const right = childNode(node, 'right')
      if (right !== undefined) collectReferences(right, scopes, references, usages)
      const body = childNode(node, 'body')
      if (body !== undefined) collectReferences(body, scopes, references, usages)
      scopes.pop()
      return
    }
    case 'SwitchStatement': {
      const discriminant = childNode(node, 'discriminant')
      if (discriminant !== undefined) collectReferences(discriminant, scopes, references, usages)
      scopes.push(new Set())
      for (const switchCase of nodeArray(node, 'cases')) collectReferences(switchCase, scopes, references, usages)
      scopes.pop()
      return
    }
    case 'BlockStatement':
    case 'StaticBlock': {
      scopes.push(new Set())
      for (const statement of nodeArray(node, 'body')) collectReferences(statement, scopes, references, usages)
      scopes.pop()
      return
    }
    case 'MemberExpression':
    case 'OptionalMemberExpression': {
      const object = childNode(node, 'object')
      if (object !== undefined) collectReferences(object, scopes, references, usages)
      if (node.computed === true) {
        const property = childNode(node, 'property')
        if (property !== undefined) collectReferences(property, scopes, references, usages)
      }
      return
    }
    case 'Property':
    case 'MethodDefinition':
    case 'PropertyDefinition':
    case 'AccessorProperty': {
      collectDecorators(node, scopes, references, usages)
      if (node.computed === true) {
        const key = childNode(node, 'key')
        if (key !== undefined) collectReferences(key, scopes, references, usages)
      }
      const value = childNode(node, 'value')
      if (value !== undefined) collectReferences(value, scopes, references, usages)
      return
    }
    case 'JSXElement': {
      const opening = childNode(node, 'openingElement')
      if (opening !== undefined) collectReferences(opening, scopes, references, usages)
      for (const child of nodeArray(node, 'children')) collectReferences(child, scopes, references, usages)
      return
    }
    case 'JSXOpeningElement': {
      const name = childNode(node, 'name')
      if (name !== undefined) collectReferences(name, scopes, references, usages)
      for (const attribute of nodeArray(node, 'attributes')) collectReferences(attribute, scopes, references, usages)
      return
    }
    case 'JSXClosingElement':
      return
    case 'JSXMemberExpression': {
      const object = childNode(node, 'object')
      if (object !== undefined) collectReferences(object, scopes, references, usages)
      return
    }
    case 'JSXAttribute': {
      const value = childNode(node, 'value')
      if (value !== undefined) collectReferences(value, scopes, references, usages)
      return
    }
    case 'JSXSpreadAttribute': {
      const argument = childNode(node, 'argument')
      if (argument !== undefined) collectReferences(argument, scopes, references, usages)
      return
    }
    case 'JSXExpressionContainer': {
      const expression = childNode(node, 'expression')
      if (expression !== undefined) collectReferences(expression, scopes, references, usages)
      return
    }
    case 'JSXFragment': {
      for (const child of nodeArray(node, 'children')) collectReferences(child, scopes, references, usages)
      return
    }
    case 'LabeledStatement': {
      const body = childNode(node, 'body')
      if (body !== undefined) collectReferences(body, scopes, references, usages)
      return
    }
    case 'BreakStatement':
    case 'ContinueStatement':
      return
    case 'CatchClause': {
      scopes.push(new Set())
      const param = childNode(node, 'param')
      if (param !== undefined) bindPattern(param, scopes, references, usages)
      const body = childNode(node, 'body')
      if (body !== undefined) collectReferences(body, scopes, references, usages)
      scopes.pop()
      return
    }
    default:
      walkChildren(node, scopes, references, usages)
  }
}

function walkChildren(node: AstNode, scopes: Set<string>[], references: Set<string>, usages?: Set<string>): void {
  for (const [key, value] of Object.entries(node)) {
    if (nonChildKeys.has(key)) continue
    if (isNode(value)) collectReferences(value, scopes, references, usages)
    else if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) collectReferences(item, scopes, references, usages)
    }
  }
}

function topLevelDeclarations(body: readonly AstNode[]): AstNode[] {
  const declarations: AstNode[] = []
  for (const statement of body) {
    const type = nodeType(statement)
    if (type === 'ImportDeclaration' || type === 'ExportDefaultDeclaration' || type === 'TSImportEqualsDeclaration')
      continue
    if (type === 'ExportNamedDeclaration') {
      const declaration = childNode(statement, 'declaration')
      if (declaration !== undefined) declarations.push(declaration)
      continue
    }
    if (type === 'TSInterfaceDeclaration' || type === 'TSTypeAliasDeclaration' || type === 'TSDeclareFunction') continue
    declarations.push(statement)
  }
  return declarations
}

function patternNames(pattern: AstNode, names: string[]): void {
  const type = nodeType(pattern)
  if (type === 'Identifier') {
    names.push(String(pattern.name))
    return
  }
  if (type === 'ObjectPattern') {
    for (const property of nodeArray(pattern, 'properties')) {
      if (nodeType(property) === 'RestElement') {
        const argument = childNode(property, 'argument')
        if (argument !== undefined) patternNames(argument, names)
        continue
      }
      const value = childNode(property, 'value')
      if (value !== undefined) patternNames(value, names)
    }
    return
  }
  if (type === 'ArrayPattern') {
    for (const element of nodeArray(pattern, 'elements')) patternNames(element, names)
    return
  }
  if (type === 'AssignmentPattern') {
    const left = childNode(pattern, 'left')
    if (left !== undefined) patternNames(left, names)
    return
  }
  if (type === 'RestElement') {
    const argument = childNode(pattern, 'argument')
    if (argument !== undefined) patternNames(argument, names)
    return
  }
  if (type === 'TSParameterProperty') {
    const parameter = childNode(pattern, 'parameter')
    if (parameter !== undefined) patternNames(parameter, names)
  }
}

function declarationNames(node: AstNode): string[] {
  const type = nodeType(node)
  if (type === 'VariableDeclaration') {
    const names: string[] = []
    for (const declarator of nodeArray(node, 'declarations')) {
      const id = childNode(declarator, 'id')
      if (id !== undefined) patternNames(id, names)
    }
    return names
  }
  if (type === 'FunctionDeclaration' || type === 'ClassDeclaration' || type === 'TSEnumDeclaration') {
    const id = childNode(node, 'id')
    return id === undefined ? [] : [String(id.name)]
  }
  if (type === 'TSModuleDeclaration') {
    const id = childNode(node, 'id')
    if (id === undefined) return []
    return [nodeType(id) === 'Literal' ? String(id.value) : String(id.name)]
  }
  return []
}

function importsFrom(body: readonly AstNode[]): Map<string, ImportBinding> {
  const imports = new Map<string, ImportBinding>()
  for (const statement of body) {
    if (nodeType(statement) !== 'ImportDeclaration') continue
    const module = String(statement.source && (statement.source as AstNode).value)
    for (const specifier of nodeArray(statement, 'specifiers')) {
      const local = childNode(specifier, 'local')
      const name = identifierName(local)
      if (name === undefined) continue
      const type = nodeType(specifier)
      if (type === 'ImportSpecifier') {
        const imported = childNode(specifier, 'imported')
        imports.set(name, {
          module,
          imported:
            identifierName(imported) ??
            (imported !== undefined && nodeType(imported) === 'Literal' && typeof imported.value === 'string'
              ? imported.value
              : name)
        })
      } else if (type === 'ImportNamespaceSpecifier') {
        imports.set(name, {module, namespace: true})
      } else if (type === 'ImportDefaultSpecifier') {
        imports.set(name, {module, default: true})
      }
    }
  }
  return imports
}

function componentBindings(body: readonly AstNode[]): Map<string, ComponentBinding> {
  const bindings = new Map<string, ComponentBinding>()
  for (const statement of body) {
    const declaration =
      nodeType(statement) === 'ExportNamedDeclaration' ? childNode(statement, 'declaration') : statement
    if (declaration === undefined || nodeType(declaration) !== 'VariableDeclaration') continue
    for (const declarator of nodeArray(declaration, 'declarations')) {
      const id = childNode(declarator, 'id')
      const init = childNode(declarator, 'init')
      if (id === undefined || init === undefined) continue
      if (nodeType(id) === 'Identifier') {
        bindings.set(String(id.name), {target: unwrap(init)})
        continue
      }
      if (nodeType(id) === 'ObjectPattern') {
        for (const property of nodeArray(id, 'properties')) {
          const value = childNode(property, 'value')
          const key = childNode(property, 'key')
          if (value === undefined || nodeType(value) !== 'Identifier') continue
          const propertyKey =
            identifierName(key) ??
            (key !== undefined && nodeType(key) === 'Literal' && typeof key.value === 'string' ? key.value : undefined)
          if (propertyKey === undefined) continue
          bindings.set(String(value.name), {
            target: {
              type: 'MemberExpression',
              start: 0,
              end: 0,
              object: unwrap(init),
              property: {type: 'Identifier', name: propertyKey, start: 0, end: 0}
            }
          })
        }
      }
    }
  }
  return bindings
}

function resolveComponent(
  node: AstNode,
  imports: Map<string, ImportBinding>,
  bindings: Map<string, ComponentBinding>,
  seen = new Set<string>()
): string {
  const value = unwrap(node)
  const type = nodeType(value)
  if (type === 'Literal' && typeof value.value === 'string') return value.value
  if (type === 'Identifier') {
    const name = String(value.name)
    if (seen.has(name)) fail(`Circular component alias: ${name}`)
    seen.add(name)
    const imported = imports.get(name)
    if (imported !== undefined) {
      if (imported.module !== '@bilimusic/plugin-ui/preact' || imported.imported === undefined)
        fail(`View component ${name} must be imported from @bilimusic/plugin-ui/preact`)
      return imported.imported
    }
    const binding = bindings.get(name)
    if (binding?.target !== undefined) return resolveComponent(binding.target, imports, bindings, seen)
    if (binding?.imported !== undefined) return binding.imported
    fail(`Cannot resolve view component ${name}; import it from @bilimusic/plugin-ui/preact or use its canonical name`)
  }
  if (type === 'MemberExpression') {
    const object = childNode(value, 'object')
    const property = childNode(value, 'property')
    if (object === undefined || property === undefined || value.computed === true)
      fail('View components must be static')
    const objectName = identifierName(unwrap(object))
    const propertyKey = identifierName(property)
    if (objectName === undefined || propertyKey === undefined) fail('View components must be static')
    const imported = imports.get(objectName)
    if (
      imported?.module === '@bilimusic/plugin-ui/preact' &&
      (imported.namespace === true || imported.imported === 'components')
    )
      return propertyKey
    const binding = bindings.get(objectName)
    if (binding?.namespaceObject !== undefined) return propertyKey
    if (binding?.target !== undefined) {
      const target = unwrap(binding.target)
      if (nodeType(target) === 'Identifier') {
        const targetImport = imports.get(String(target.name))
        if (
          targetImport?.module === '@bilimusic/plugin-ui/preact' &&
          (targetImport.namespace === true || targetImport.imported === 'components')
        )
          return propertyKey
      }
    }
    fail(`Cannot resolve view component ${objectName}.${propertyKey}; import it from @bilimusic/plugin-ui/preact`)
  }
  fail('View components must be host component objects or canonical names')
}

function evaluate(
  node: AstNode,
  source: string,
  imports: Map<string, ImportBinding>,
  values: Map<string, AstNode>
): unknown {
  const value = unwrap(node)
  const type = nodeType(value)
  switch (type) {
    case 'Literal':
      return value.value
    case 'TemplateLiteral': {
      const expressions = nodeArray(value, 'expressions')
      if (expressions.length > 0) break
      const quasis = nodeArray(value, 'quasis')
      return quasis
        .map(quasi => String((quasi.value as {cooked?: string; raw?: string} | undefined)?.cooked ?? ''))
        .join('')
    }
    case 'Identifier': {
      const name = String(value.name)
      const initializer = values.get(name)
      if (initializer === undefined) fail(`View metadata ${name} must be a literal or a top-level const`)
      return evaluate(initializer, source, imports, values)
    }
    case 'MemberExpression': {
      const object = childNode(value, 'object')
      const property = childNode(value, 'property')
      if (object === undefined || property === undefined || value.computed === true) break
      const objectValue = evaluate(object, source, imports, values)
      const key = identifierName(property)
      if (key === undefined || typeof objectValue !== 'object' || objectValue === null || Array.isArray(objectValue))
        break
      return (objectValue as Record<string, unknown>)[key]
    }
    case 'ObjectExpression': {
      const result: Record<string, unknown> = {}
      for (const property of nodeArray(value, 'properties')) {
        if (nodeType(property) !== 'Property') fail('View metadata objects must be static')
        const key = propertyName(property)
        const propertyValueNode = propertyValue(property)
        if (key === undefined || propertyValueNode === undefined) fail('View metadata objects must be static')
        result[key] = evaluate(propertyValueNode, source, imports, values)
      }
      return result
    }
    case 'ArrayExpression':
      return nodeArray(value, 'elements').map(element => evaluate(element, source, imports, values))
    default:
      break
  }
  fail(`View metadata must be statically evaluable: ${source.slice(nodeStart(value), nodeEnd(value))}`)
}

function readMetadata(
  object: AstNode,
  source: string,
  imports: Map<string, ImportBinding>,
  bindings: Map<string, ComponentBinding>,
  values: Map<string, AstNode>
): StandardViewMetadata {
  for (const property of nodeArray(object, 'properties')) {
    if (nodeType(property) === 'SpreadElement')
      fail('defineStandardView options cannot use spread; list each field explicitly')
    if (nodeType(property) !== 'Property' || property.method === true || property.computed === true)
      fail('defineStandardView options must be plain properties')
  }
  assertKnownKeys(
    Object.fromEntries(nodeArray(object, 'properties').map(property => [propertyName(property) ?? '', property])),
    knownFields,
    'defineStandardView'
  )
  const field = (name: string): AstNode | undefined => {
    const property = objectProperty(object, name)
    return property === undefined ? undefined : propertyValue(property)
  }
  const idValue = field('id')
  const titleValue = field('title')
  const presentationValue = field('presentation')
  const registrationValue = field('registration')
  const fallbackValue = field('fallback')
  const skeletonValue = field('skeleton')
  const iconValue = field('icon')
  const componentsValue = field('components')
  const metadata: StandardViewMetadata = {}
  if (componentsValue === undefined) {
    metadata.autoComponents = true
  } else {
    const componentsNode = unwrap(componentsValue)
    if (nodeType(componentsNode) === 'ArrayExpression') {
      const components = nodeArray(componentsNode, 'elements').map(element => {
        const name = resolveComponent(element, imports, bindings)
        if (!hostComponentNames.has(name)) fail(`Unknown host component: ${name}`)
        return name
      })
      if (components.length === 0) fail('defineStandardView.components must not be empty')
      metadata.components = [...new Set(components)]
    } else if (nodeType(componentsNode) === 'Literal' && typeof componentsNode.value === 'boolean') {
      if (componentsNode.value === true) metadata.autoComponents = true
    } else {
      fail('defineStandardView.components must be an array literal, true or false')
    }
  }
  if (idValue !== undefined)
    metadata.id = expectLocalId(evaluate(idValue, source, imports, values), 'defineStandardView.id')
  if (titleValue !== undefined)
    metadata.title = expectString(evaluate(titleValue, source, imports, values), 'defineStandardView.title', 160)
  if (presentationValue !== undefined)
    metadata.presentation = expectEnum(
      evaluate(presentationValue, source, imports, values),
      ['page', 'panel', 'dialog'] as const,
      'defineStandardView.presentation'
    )
  if (registrationValue !== undefined)
    metadata.registration = expectLocalId(
      evaluate(registrationValue, source, imports, values),
      'defineStandardView.registration'
    )
  if (fallbackValue !== undefined)
    metadata.fallback = expectLocalId(evaluate(fallbackValue, source, imports, values), 'defineStandardView.fallback')
  if (skeletonValue !== undefined)
    metadata.skeleton = expectEnum(
      evaluate(skeletonValue, source, imports, values),
      ['list', 'detail', 'grid'] as const,
      'defineStandardView.skeleton'
    )
  if (iconValue !== undefined) {
    const icon = expectRecord(evaluate(iconValue, source, imports, values), 'defineStandardView.icon')
    assertKnownKeys(icon, ['kind', 'id'], 'defineStandardView.icon')
    metadata.icon = {
      kind: expectEnum(icon.kind, ['host', 'plugin'] as const, 'defineStandardView.icon.kind'),
      id: expectLocalId(icon.id, 'defineStandardView.icon.id')
    }
  }
  return metadata
}

/** One fragment of the assembled runtime module. */
interface RuntimeFragment {
  text: string
  /** Offset of the fragment in the merged module; absent for generated code. */
  offset?: number
  /** Join with the previous fragment without a newline; used for the export line. */
  inline?: boolean
}

interface RuntimeAssembly {
  code: string
  map: EncodedSourceMap
}

function lineStartOffsets(source: string): number[] {
  const starts = [0]
  for (let index = 0; index < source.length; index += 1) {
    if (source.charCodeAt(index) === 10) starts.push(index + 1)
  }
  return starts
}

function positionAt(starts: readonly number[], offset: number): {line: number; column: number} {
  let low = 0
  let high = starts.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if ((starts[middle] as number) <= offset) low = middle
    else high = middle - 1
  }
  return {line: low, column: offset - (starts[low] as number)}
}

/**
 * Joins the runtime fragments with newlines and records a mapping for every
 * kept source line so the nested Vite build can compose it with its own map.
 */
function assembleRuntime(
  fragments: readonly RuntimeFragment[],
  source: string,
  sourceName: string,
  file: string
): RuntimeAssembly {
  const map = new GenMapping({file})
  setSourceContent(map, sourceName, source)
  const starts = lineStartOffsets(source)
  let code = ''
  let line = 0
  let column = 0
  fragments.forEach((fragment, index) => {
    if (index > 0 && fragment.inline !== true) {
      code += '\n'
      line += 1
      column = 0
    }
    if (fragment.offset !== undefined) {
      const origin = positionAt(starts, fragment.offset)
      addSegment(map, line, column, sourceName, origin.line, origin.column)
      let offset = fragment.offset
      let generatedLine = line
      let newline = source.indexOf('\n', offset)
      while (newline !== -1 && newline < fragment.offset + fragment.text.length) {
        offset = newline + 1
        generatedLine += 1
        addSegment(map, generatedLine, 0, sourceName, origin.line + (generatedLine - line), 0)
        newline = source.indexOf('\n', offset)
      }
    }
    code += fragment.text
    const newlines = fragment.text.split('\n').length - 1
    if (newlines > 0) {
      line += newlines
      column = fragment.text.length - fragment.text.lastIndexOf('\n') - 1
    } else {
      column += fragment.text.length
    }
  })
  return {code, map: toEncodedMap(map)}
}

function runtimeModule(
  source: string,
  body: readonly AstNode[],
  ui: AstNode,
  imports: Map<string, ImportBinding>,
  sourceName: string,
  file: string
): RuntimeAssembly {
  const uiSource = source.slice(nodeStart(ui), nodeEnd(ui))
  const declarations = topLevelDeclarations(body)
  const needed = new Set<string>()
  collectReferences(ui, [new Set()], needed)
  const included = new Set<AstNode>()
  let changed = true
  while (changed) {
    changed = false
    for (const declaration of declarations) {
      if (included.has(declaration)) continue
      const names = declarationNames(declaration)
      if (!names.some(name => needed.has(name))) continue
      if (unsupportedDeclarations.has(nodeType(declaration)))
        fail(
          `Standard views cannot use ${nodeType(declaration)} in the UI module (${names.join(', ')}); use plain objects and functions, or move it to the backend`
        )
      included.add(declaration)
      collectReferences(declaration, [new Set()], needed)
      changed = true
    }
  }
  const runtimeDeclarations = [...included]
    .sort((left, right) => nodeStart(left) - nodeStart(right))
    .map(declaration => ({
      text: source.slice(nodeStart(declaration), nodeEnd(declaration)),
      offset: nodeStart(declaration)
    }))
  const importStatements: {text: string; offset: number}[] = []
  for (const statement of body) {
    if (nodeType(statement) !== 'ImportDeclaration') continue
    if (statement.importKind === 'type') continue
    const specifiers = nodeArray(statement, 'specifiers')
    if (specifiers.length === 0) fail('Standard views must not use side-effect imports')
    const names = specifiers
      .map(specifier => identifierName(childNode(specifier, 'local')))
      .filter((name): name is string => name !== undefined)
    if (!names.some(name => needed.has(name))) continue
    importStatements.push({text: source.slice(nodeStart(statement), nodeEnd(statement)), offset: nodeStart(statement)})
  }
  const uiType = nodeType(unwrap(ui))
  let wraps: boolean
  if (uiType === 'CallExpression') {
    const callee = identifierName(childNode(unwrap(ui), 'callee'))
    const imported = callee === undefined ? undefined : imports.get(callee)
    if (imported?.module !== '@bilimusic/plugin-ui/preact' || imported.imported !== 'preactView')
      fail('defineStandardView.ui must be a Preact component or a preactView(...) call')
    wraps = false
  } else if (
    uiType === 'Identifier' ||
    uiType === 'ArrowFunctionExpression' ||
    uiType === 'FunctionExpression' ||
    uiType === 'ClassExpression'
  ) {
    wraps = true
  } else {
    fail('defineStandardView.ui must be a Preact component or a preactView(...) call')
  }
  const fragments: RuntimeFragment[] = []
  if (wraps) fragments.push({text: `import {preactView as __bmplugin_preactView} from '@bilimusic/plugin-ui/preact'`})
  for (const statement of importStatements) fragments.push(statement)
  for (const declaration of runtimeDeclarations) fragments.push(declaration)
  fragments.push({text: 'export default '})
  if (wraps) {
    fragments.push({text: '__bmplugin_preactView(', inline: true})
    fragments.push({text: uiSource, offset: nodeStart(ui), inline: true})
    fragments.push({text: ')', inline: true})
  } else {
    fragments.push({text: uiSource, offset: nodeStart(ui), inline: true})
  }
  return assembleRuntime(fragments, source, sourceName, file)
}

/**
 * Parses a merged `defineStandardView` module and splits it into manifest
 * metadata and a runtime module. The source is never imported or executed.
 */
export function extractStandardView(file: string, source: string, sourceName = file): ExtractedStandardView {
  const parsed = parseSync(file, source, {lang: languageFor(file), sourceType: 'module', range: true})
  const error = parsed.errors.find(item => String(item.severity) === 'Error')
  if (error !== undefined) {
    const codeframe = error.codeframe === null ? '' : '\n' + error.codeframe
    fail(`Failed to parse standard view ${file}: ${error.message}${codeframe}`)
  }
  const program = parsed.program as unknown as AstNode
  const body = nodeArray(program, 'body')
  const imports = importsFrom(body)
  const bindings = componentBindings(body)
  const values = new Map<string, AstNode>()
  for (const declaration of body) {
    const target =
      nodeType(declaration) === 'ExportNamedDeclaration' ? childNode(declaration, 'declaration') : declaration
    if (target === undefined || nodeType(target) !== 'VariableDeclaration') continue
    for (const declarator of nodeArray(target, 'declarations')) {
      const id = childNode(declarator, 'id')
      const init = childNode(declarator, 'init')
      if (id !== undefined && nodeType(id) === 'Identifier' && init !== undefined) values.set(String(id.name), init)
    }
  }
  const defaultExport = body.find(statement => nodeType(statement) === 'ExportDefaultDeclaration')
  if (defaultExport === undefined) fail(`${file} must default-export defineStandardView({...})`)
  const call = childNode(defaultExport, 'declaration')
  if (call === undefined || nodeType(call) !== 'CallExpression')
    fail(`${file} must default-export defineStandardView({...})`)
  const callee = childNode(call, 'callee')
  const calleeName = identifierName(callee)
  if (calleeName === undefined) fail(`${file} must default-export defineStandardView({...})`)
  const calleeImport = imports.get(calleeName)
  if (calleeImport?.module !== defineStandardViewModule || calleeImport.imported !== 'defineStandardView')
    fail(`${file} must import defineStandardView from ${defineStandardViewModule}`)
  const rawArgument = nodeArray(call, 'arguments')[0]
  const argument = rawArgument === undefined ? undefined : unwrap(rawArgument)
  if (argument === undefined || nodeType(argument) !== 'ObjectExpression')
    fail(`${file} defineStandardView argument must be an object literal`)
  const ui = objectProperty(argument, 'ui')
  const uiValue = ui === undefined ? undefined : propertyValue(ui)
  if (uiValue === undefined) fail(`${file} defineStandardView.ui is required`)
  try {
    const metadata = readMetadata(argument, source, imports, bindings, values)
    const runtime = runtimeModule(source, body, uiValue, imports, sourceName, file)
    return {metadata, runtime: runtime.code, runtimeMap: runtime.map}
  } catch (error) {
    if (error instanceof Error && !error.message.includes(file)) error.message = `${file}: ${error.message}`
    throw error
  }
}

/** Host components and local modules referenced by one standard UI module. */
export interface StandardModuleDependencies {
  /** Host component names imported or re-exported from `@bilimusic/plugin-ui/preact`. */
  components: string[]
  /** Relative module specifiers that must be scanned for nested components. */
  imports: string[]
}

const hostUiModule = '@bilimusic/plugin-ui/preact'

function parseStandardModule(file: string, source: string): AstNode[] {
  const parsed = parseSync(file, source, {lang: languageFor(file), sourceType: 'module', range: true})
  const error = parsed.errors.find(item => String(item.severity) === 'Error')
  if (error !== undefined) {
    const codeframe = error.codeframe === null ? '' : '\n' + error.codeframe
    fail(`Failed to parse standard UI module ${file}: ${error.message}${codeframe}`)
  }
  return nodeArray(parsed.program as unknown as AstNode, 'body')
}

function isRelativeSpecifier(specifier: string): boolean {
  return specifier.startsWith('./') || specifier.startsWith('../')
}

function isTypeOnly(node: AstNode): boolean {
  return node.importKind === 'type' || node.exportKind === 'type'
}

function literalString(node: AstNode | undefined): string | undefined {
  const value = node === undefined ? undefined : unwrap(node)
  return value !== undefined && nodeType(value) === 'Literal' && typeof value.value === 'string'
    ? value.value
    : undefined
}

function addHostComponent(name: string, components: Set<string>, label: string): void {
  if (!hostComponentNames.has(name)) fail(`${label}: unknown host component ${name}`)
  components.add(name)
}

function collectHostBinding(
  imported: string,
  local: string | undefined,
  components: Set<string>,
  namespaces: Set<string>,
  label: string
): void {
  if (imported === 'preactView') return
  if (imported === 'components') {
    if (local !== undefined) namespaces.add(local)
    return
  }
  addHostComponent(imported, components, label)
}

function collectNamespaceMember(
  objectName: string,
  property: AstNode | undefined,
  computed: boolean,
  components: Set<string>,
  label: string
): void {
  let fallbackName: string | undefined
  if (property !== undefined && nodeType(property) === 'JSXIdentifier') fallbackName = String(property.name)
  const name = computed ? literalString(property) : (identifierName(property) ?? fallbackName)
  if (name === undefined)
    fail(`${label}: cannot statically determine the host component read from ${objectName}; import components by name`)
  addHostComponent(name, components, label)
}

/**
 * Walks a module for components read through `components` or a namespace import,
 * including destructuring like `const {Button} = components`. Destructured
 * bindings are only registered when the module actually uses them.
 */
function collectNamespaceMembers(
  node: AstNode,
  namespaces: ReadonlySet<string>,
  components: Set<string>,
  label: string,
  usages?: ReadonlySet<string>
): void {
  const type = nodeType(node)
  if (wrapperExpressions.has(type)) {
    const expression = childNode(node, 'expression')
    if (expression !== undefined) collectNamespaceMembers(expression, namespaces, components, label, usages)
    return
  }
  if (type.startsWith('TS')) return
  if (type === 'MemberExpression' || type === 'OptionalMemberExpression') {
    const object = childNode(node, 'object')
    const target = object === undefined ? undefined : unwrap(object)
    if (target !== undefined && nodeType(target) === 'Identifier' && namespaces.has(String(target.name))) {
      collectNamespaceMember(
        String(target.name),
        childNode(node, 'property'),
        node.computed === true,
        components,
        label
      )
    }
  } else if (type === 'JSXMemberExpression') {
    const object = childNode(node, 'object')
    const name =
      object !== undefined && (nodeType(object) === 'JSXIdentifier' || nodeType(object) === 'Identifier')
        ? String(object.name)
        : undefined
    if (name !== undefined && namespaces.has(name)) {
      collectNamespaceMember(name, childNode(node, 'property'), false, components, label)
    }
  } else if (type === 'VariableDeclarator') {
    const init = childNode(node, 'init')
    const target = init === undefined ? undefined : unwrap(init)
    const id = childNode(node, 'id')
    if (
      target !== undefined &&
      nodeType(target) === 'Identifier' &&
      namespaces.has(String(target.name)) &&
      id !== undefined
    ) {
      const pattern = unwrap(id)
      if (nodeType(pattern) === 'ObjectPattern') {
        for (const property of nodeArray(pattern, 'properties')) {
          if (nodeType(property) === 'RestElement')
            fail(
              `${label}: cannot statically determine host components from rest destructuring of ${String(target.name)}`
            )
          const key = propertyName(property)
          if (key === undefined)
            fail(`${label}: cannot statically determine a host component destructured from ${String(target.name)}`)
          const valuePattern = propertyValue(property)
          const boundNames: string[] = []
          if (valuePattern !== undefined) patternNames(valuePattern, boundNames)
          if (boundNames.length === 0 || usages === undefined || boundNames.some(name => usages.has(name)))
            addHostComponent(key, components, label)
        }
      }
    }
  }
  for (const [key, value] of Object.entries(node)) {
    if (nonChildKeys.has(key)) continue
    if (isNode(value)) collectNamespaceMembers(value, namespaces, components, label, usages)
    else if (Array.isArray(value)) {
      for (const item of value) if (isNode(item)) collectNamespaceMembers(item, namespaces, components, label, usages)
    }
  }
}

function importSpecifiersUsed(statement: AstNode, usages: ReadonlySet<string>): boolean {
  const specifiers = nodeArray(statement, 'specifiers')
  if (specifiers.length === 0) return true
  for (const specifier of specifiers) {
    if (isTypeOnly(specifier)) continue
    const local = identifierName(childNode(specifier, 'local'))
    if (local !== undefined && usages.has(local)) return true
  }
  return false
}

/**
 * Collects host components imported and actually used (or re-exported) in one
 * standard UI module, plus relative imports that may contain more components.
 * Traversal stays static and never executes the module.
 */
export function standardModuleDependencies(file: string, source: string, label = file): StandardModuleDependencies {
  const body = parseStandardModule(file, source)
  const components = new Set<string>()
  const namespaces = new Set<string>()
  const imports = new Set<string>()
  const program: AstNode = {type: 'Program', body, start: 0, end: 0}
  const references = new Set<string>()
  const usages = new Set<string>()
  collectReferences(program, [new Set()], references, usages)
  for (const statement of body) {
    if (nodeType(statement) !== 'ExportNamedDeclaration' || isTypeOnly(statement)) continue
    if (childNode(statement, 'source') !== undefined) continue
    for (const specifier of nodeArray(statement, 'specifiers')) {
      if (isTypeOnly(specifier)) continue
      const local = identifierName(childNode(specifier, 'local'))
      if (local !== undefined) {
        usages.add(local)
        references.add(local)
      }
    }
  }
  for (const statement of body) {
    const type = nodeType(statement)
    if (type === 'ImportDeclaration') {
      if (isTypeOnly(statement)) continue
      const module = literalString(childNode(statement, 'source')) ?? ''
      if (module === hostUiModule) {
        for (const specifier of nodeArray(statement, 'specifiers')) {
          if (isTypeOnly(specifier)) continue
          const local = identifierName(childNode(specifier, 'local'))
          if (local !== undefined && !references.has(local)) continue
          if (nodeType(specifier) === 'ImportSpecifier') {
            const imported = childNode(specifier, 'imported')
            const name = identifierName(imported) ?? literalString(imported) ?? local
            if (name !== undefined) collectHostBinding(name, local, components, namespaces, label)
          } else if (nodeType(specifier) === 'ImportNamespaceSpecifier') {
            if (local !== undefined && references.has(local)) namespaces.add(local)
          }
        }
      } else if (isRelativeSpecifier(module) && importSpecifiersUsed(statement, references)) {
        imports.add(module)
      }
    } else if (type === 'ExportNamedDeclaration') {
      if (isTypeOnly(statement)) continue
      const sourceNode = childNode(statement, 'source')
      const module = literalString(sourceNode) ?? ''
      if (module === hostUiModule) {
        for (const specifier of nodeArray(statement, 'specifiers')) {
          if (isTypeOnly(specifier)) continue
          const local = identifierName(childNode(specifier, 'local'))
          if (local !== undefined) collectHostBinding(local, undefined, components, namespaces, label)
        }
      } else if (isRelativeSpecifier(module)) {
        imports.add(module)
      }
    } else if (type === 'ExportAllDeclaration') {
      if (isTypeOnly(statement)) continue
      const module = literalString(childNode(statement, 'source')) ?? ''
      if (module === hostUiModule) for (const name of hostComponentNames) components.add(name)
      else if (isRelativeSpecifier(module)) imports.add(module)
    }
  }
  if (namespaces.size > 0) collectNamespaceMembers(program, namespaces, components, label, usages)
  return {components: [...components], imports: [...imports]}
}
