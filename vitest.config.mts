import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        test: {
          name: 'unit',
          include: ['packages/*/src/**/*.test.ts', 'plugins/*/tests/**/*.test.ts', 'scripts/**/*.test.ts'],
          environment: 'node',
          globalSetup: ['scripts/dev/vitest-global-setup.ts'],
          // Vite build tests can exceed the 5s default when several suites run
          // concurrently; logic tests still fail fast for real hangs.
          testTimeout: 20_000
        }
      },
      {test: {name: 'contract', include: ['packages/*/test/contract/**/*.test.ts'], environment: 'node'}},
      {test: {name: 'e2e', include: ['e2e/**/*.spec.ts'], environment: 'node'}}
    ]
  }
})
