/// <reference types="node" />
import js from '@eslint/js'
import promise from 'eslint-plugin-promise'
import security from 'eslint-plugin-security'
import sonarjs, {configs as sonarjsConfigs} from 'eslint-plugin-sonarjs'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import type {ESLint, Linter} from 'eslint'
import {defineConfig} from 'eslint/config'

// Formatting is owned by oxfmt (`.oxfmtrc.json`), so no stylistic rules are
// enabled here. Everything else follows the plugins' recommended presets;
// type-aware rules run only on typed packages because the Node scripts and
// build tooling use the non-type-aware preset.

const scoped = (configs: Linter.Config[], files: string[]): Linter.Config[] =>
  configs.map(config => ({...config, files}))

// sonarjs is ESM and exposes a named `configs` export. promise and security are
// CommonJS `export =` plugins: Node exposes only their default export, so a
// named `configs` import would fail at runtime. All three still type against
// `@types/eslint` 9 (pulled in by `@types/eslint-plugin-promise`), so their
// plugin objects and presets are not directly assignable to ESLint 10 types.
// The rules are what this config consumes; the two casts stay at this boundary.
const flatPlugin = (plugin: unknown): ESLint.Plugin => plugin as ESLint.Plugin
const plugins: Record<string, ESLint.Plugin> = {
  promise: flatPlugin(promise),
  security: flatPlugin(security),
  sonarjs: flatPlugin(sonarjs)
}
const promiseRecommended = promise.configs['flat/recommended'] as unknown as Linter.Config
const securityRecommended = security.configs.recommended as unknown as Linter.Config
const sonarjsRecommended: Linter.Config = sonarjsConfigs.recommended
const typed = ['packages/*/src/**/*.{ts,mts}', 'packages/*/test/**/*.{ts,mts}', 'e2e/**/*.{ts,mts}']

export default defineConfig(
  {
    ignores: [
      '**/artifacts/**',
      '**/coverage/**',
      '**/dist/**',
      '**/node_modules/**',
      '**/.packed/**',
      '**/.claude/**',
      '**/.agents/**',
      '**/.local/**',
      '**/*.d.ts'
    ]
  },
  {
    // An unused disable comment means the rule was renamed, moved, or stopped
    // firing; fail instead of keeping a misleading annotation forever.
    linterOptions: {reportUnusedDisableDirectives: 'error'}
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  ...scoped(tseslint.configs.recommendedTypeChecked, typed),
  ...scoped(tseslint.configs.recommendedTypeChecked, ['scripts/**/*.ts']),
  {
    files: ['**/*.{js,mjs,cjs,ts,mts}'],
    languageOptions: {ecmaVersion: 2023, sourceType: 'module', globals: {...globals.node}},
    plugins,
    rules: {
      ...promiseRecommended.rules,
      ...securityRecommended.rules,
      ...sonarjsRecommended.rules,
      eqeqeq: ['error', 'smart'],
      // CLI and build scripts report through stdout by design.
      'no-console': 'off',
      // Object injection and timing-attack heuristics flag ordinary map and
      // string comparisons; they are too coarse to separate an attack from a
      // lookup and would train people to ignore the report.
      'security/detect-object-injection': 'off',
      'security/detect-possible-timing-attacks': 'off',
      // Evaluated code is never legitimate outside the test harness.
      'security/detect-eval-with-expression': 'error',
      // `promise/always-return` fires on side-effect `.then()` chains whose
      // value is unused; `@typescript-eslint/no-floating-promises` covers the
      // actual risk of dropping a promise.
      'promise/always-return': 'warn',
      'promise/no-nesting': 'error',
      // Structural maintainability rules are reported, not enforced; every
      // warning still fails the budget gate until it is fixed.
      'sonarjs/cognitive-complexity': 'warn',
      'sonarjs/no-nested-conditional': 'warn',
      // Intentionally unused parameters and destructured bindings use a
      // leading underscore.
      '@typescript-eslint/no-unused-vars': [
        'error',
        {
          argsIgnorePattern: '^_',
          caughtErrorsIgnorePattern: '^_',
          ignoreRestSiblings: true,
          varsIgnorePattern: '^_'
        }
      ]
    }
  },
  {
    files: typed,
    languageOptions: {
      parserOptions: {projectService: true, tsconfigRootDir: import.meta.dirname}
    }
  },
  {
    files: ['scripts/**/*.ts'],
    languageOptions: {
      parserOptions: {project: './tsconfig.scripts.json', tsconfigRootDir: import.meta.dirname}
    }
  },
  {
    // This package is build tooling: it reads and writes the author's project
    // paths, so the filename is data rather than an injection source.
    files: ['packages/vite-bmplugin/src/**/*.ts'],
    rules: {
      'security/detect-non-literal-fs-filename': 'off'
    }
  },
  {
    // Test fixtures and build scripts read paths and launch tools by design.
    files: ['**/*.test.{ts,mts,mjs}', 'e2e/**/*.{ts,mts}', 'scripts/**/*.ts'],
    rules: {
      'security/detect-child-process': 'off',
      'security/detect-non-literal-fs-filename': 'off',
      'sonarjs/code-eval': 'off',
      'sonarjs/no-os-command-from-path': 'off'
    }
  }
)
