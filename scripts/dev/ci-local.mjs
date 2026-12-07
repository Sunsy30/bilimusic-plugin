#!/usr/bin/env node
// Single local entry for the checks CI runs. Modes map to the pipeline stages:
//   push  fast subset, also used by .githooks/pre-push
//   pr    push + audit, the default for a pull request
//   full  pr + contract E2E, before a release
//   fix   apply the automatic fixes (lint --fix, format)
import {spawnSync} from 'node:child_process'
import process from 'node:process'

const run = (name, command) => [name, `pnpm run ${command}`]

const push = [
  run('secrets', 'secrets'),
  run('lint', 'lint'),
  run('format', 'format:check'),
  run('typecheck', 'typecheck'),
  run('test', 'test')
]

const modes = {
  push,
  pr: [...push, run('audit', 'audit')],
  full: [...push, run('audit', 'audit'), run('e2e', 'e2e')],
  fix: [run('lint:fix', 'lint:fix'), run('format', 'format')]
}

const mode = process.argv[2] ?? 'pr'
if (!modes[mode]) {
  console.error(`Unknown mode ${mode}; use ${Object.keys(modes).join(', ')}`)
  process.exit(2)
}

for (const [name, command] of modes[mode]) {
  console.log(`\n▸ ${name}`)
  const result = spawnSync(command, {stdio: 'inherit', shell: true})
  if (result.error || result.status !== 0) {
    const detail = result.error ? result.error.message : `exit ${result.status}`
    console.error(`\n✗ ${name} failed (${detail})`)
    process.exit(1)
  }
  console.log(`✓ ${name}`)
}

console.log(`\n${mode} checks passed`)
