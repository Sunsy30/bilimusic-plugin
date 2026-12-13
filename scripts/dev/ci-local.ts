#!/usr/bin/env node
// Single local entry for the checks CI runs. Modes map to the pipeline stages:
//   push  fast subset, also used by .githooks/pre-push
//   pr    push + audit, the default for a pull request
//   full  pr + contract E2E, before a release
//   fix   apply the automatic fixes (lint --fix, format)
import {spawnSync} from 'node:child_process'
import process from 'node:process'

type Check = [name: string, command: string]

const run = (name: string, command: string): Check => [name, `pnpm run ${command}`]

const push: Check[] = [
  run('secrets', 'secrets'),
  // Workspace packages resolve each other through their built declarations, so
  // a fresh checkout must build before lint, typecheck and tests can see them.
  run('build', 'build'),
  run('lint', 'lint'),
  run('format', 'format:check'),
  run('typecheck', 'typecheck'),
  run('host-sdk', 'check:host-snapshot'),
  run('proto-drift', 'check:proto-drift'),
  run('readme', 'check:readme'),
  run('changelog', 'check:changelog'),
  run('test', 'test'),
  run('package', 'check:package')
]

const modes: Record<string, Check[]> = {
  push,
  pr: [...push, run('audit', 'audit')],
  full: [...push, run('audit', 'audit'), run('e2e', 'e2e')],
  fix: [run('lint:fix', 'lint:fix'), run('format', 'format')]
}

const mode = process.argv[2] ?? 'pr'
const checks = modes[mode]
if (!checks) {
  console.error(`Unknown mode ${mode}; use ${Object.keys(modes).join(', ')}`)
  process.exit(2)
}

for (const [name, command] of checks) {
  console.log(`\n▸ ${name}`)
  const result = spawnSync(command, {stdio: 'inherit', shell: true})
  if (result.error ?? result.status !== 0) {
    const detail = result.error ? result.error.message : `exit ${result.status}`
    console.error(`\n✗ ${name} failed (${detail})`)
    process.exit(1)
  }
  console.log(`✓ ${name}`)
}

console.log(`\n${mode} checks passed`)
