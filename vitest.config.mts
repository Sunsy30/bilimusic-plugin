import {defineConfig} from 'vitest/config'

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {test: {name: 'unit', include: ['packages/*/src/**/*.test.ts', 'scripts/**/*.test.ts'], environment: 'node'}},
      {test: {name: 'contract', include: ['packages/*/test/contract/**/*.test.ts'], environment: 'node'}},
      {test: {name: 'e2e', include: ['e2e/**/*.spec.ts'], environment: 'node'}}
    ]
  }
})
