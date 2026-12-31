#!/usr/bin/env node
// Single local entry for the checks CI runs. Modes map to the pipeline stages:
//   push          full fast subset including contract E2E, also used by
//                 .githooks/pre-push and the Ubuntu Node 24 CI job
//   push-runtime  platform/Node-version scoped subset for the extra OS and
//                 Node jobs; platform-independent checks already ran once in
//                 the full Ubuntu job and are not repeated on every runner
//   pr            push + audit, the default for a pull request
//   full          push + audit, kept as the release-gate alias (E2E is in push)
//   fix           apply the automatic fixes (lint --fix, format)
import {spawnSync} from 'node:child_process'
import {resolve} from 'node:path'
import process from 'node:process'
import {fileURLToPath} from 'node:url'

export type Check = [name: string, command: string]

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
  run('e2e', 'e2e'),
  run('package', 'check:package')
]

// Checks that can differ by OS or Node version. Platform-independent checks
// from `push` still run once in the full Ubuntu Node 24 job.
const pushRuntime: Check[] = [
  run('build', 'build'),
  run('typecheck', 'typecheck'),
  run('test', 'test'),
  run('package', 'check:package')
]

const modes: Record<string, Check[]> = {
  push,
  'push-runtime': pushRuntime,
  pr: [...push, run('audit', 'audit')],
  full: [...push, run('audit', 'audit')],
  fix: [run('lint:fix', 'lint:fix'), run('format', 'format')]
}

export function checksForMode(mode: string): Check[] | undefined {
  return modes[mode]
}

function main(): void {
  const mode = process.argv[2] ?? 'pr'
  const checks = checksForMode(mode)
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
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  main()
}
