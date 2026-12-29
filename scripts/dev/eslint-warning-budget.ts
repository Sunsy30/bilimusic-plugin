#!/usr/bin/env node
// Fail when ESLint reports any warning not covered by the committed baseline.
//
// The budget starts empty: a total budget lets one rule's new warning hide
// behind an unrelated rule's fix, so counts are compared per rule. `--update`
// rewrites the baseline after a deliberate reduction; the budget only moves
// down.

import {readFile, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import process from 'node:process'
import {ESLint} from 'eslint'

const root = fileURLToPath(new URL('../..', import.meta.url))
const baselinePath = fileURLToPath(new URL('./eslint-warning-budget.json', import.meta.url))
const update = process.argv.includes('--update')

// Cache per-file results by content hash; ESLint validates the config hash
// for every cached entry, so CI can safely restore the cache across runs.
const eslint = new ESLint({
  cwd: root,
  cache: true,
  cacheLocation: join(root, '.eslintcache'),
  cacheStrategy: 'content'
})
const results = await eslint.lintFiles(['.'])
const formatter = await eslint.loadFormatter('stylish')
const report = await formatter.format(results)
if (report.trim()) process.stdout.write(report)

const counts: Record<string, number> = {}
let errors = 0
for (const result of results) {
  for (const message of result.messages) {
    if (message.severity === 2) errors += 1
    if (message.severity !== 1) continue
    const rule = message.ruleId ?? '(unused-disable-directive)'
    counts[rule] = (counts[rule] ?? 0) + 1
  }
}
const sorted: Record<string, number> = Object.fromEntries(
  Object.entries(counts).sort(([left], [right]) => left.localeCompare(right))
)
const total = Object.values(sorted).reduce((sum, count) => sum + count, 0)

if (update) {
  await writeFile(baselinePath, `${JSON.stringify(sorted, null, 2)}\n`, 'utf8')
  console.log(`\nUpdated the warning budget: ${total} warnings across ${Object.keys(sorted).length} rules.`)
} else {
  const baseline = JSON.parse(await readFile(baselinePath, 'utf8')) as Record<string, number>
  const increased: string[] = []
  const reduced: string[] = []
  for (const [rule, count] of Object.entries(sorted)) {
    const allowed = baseline[rule] ?? 0
    if (count > allowed) increased.push(`${rule}: ${allowed} -> ${count}`)
    if (count < allowed) reduced.push(`${rule}: ${allowed} -> ${count}`)
  }
  for (const [rule, allowed] of Object.entries(baseline)) {
    if (!(rule in sorted)) reduced.push(`${rule}: ${allowed} -> 0`)
  }
  if (increased.length) {
    console.error('\nESLint warnings exceed the per-rule budget:')
    for (const line of increased) console.error(`  ${line}`)
    console.error('Fix the new warnings, or record a deliberate exception in eslint.config.js.')
  }
  if (reduced.length) {
    console.log('\nFewer warnings than the budget:')
    for (const line of reduced) console.log(`  ${line}`)
    console.log('Run `pnpm run lint:update-budget` to lock the reduction in.')
  }
  if (errors) console.error(`\nESLint reported ${errors} error${errors === 1 ? '' : 's'}.`)
  if (errors || increased.length) process.exitCode = 1
}
