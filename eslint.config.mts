/// <reference types="node" />
import {fileURLToPath} from 'node:url'
import js from '@eslint/js'
import jsdoc from 'eslint-plugin-jsdoc'
import promise, {configs as promiseConfig} from 'eslint-plugin-promise'
import security, {configs as securityConfigs} from 'eslint-plugin-security'
import sonarjs, {configs as sonarjsConfigs} from 'eslint-plugin-sonarjs'
import globals from 'globals'
import tseslint from 'typescript-eslint'
import type {ESLint, Linter} from 'eslint'
import {defineConfig} from 'eslint/config'
import {publicEntryFiles} from './scripts/dev/public-entries.js'

// Formatting is owned by oxfmt (`.oxfmtrc.json`), so no stylistic rules are
// enabled here. Everything else follows the plugins' recommended presets;
// type-aware rules run only on typed packages because the Node scripts and
// build tooling use the non-type-aware preset.

const scoped = (configs: Linter.Config[], files: string[]): Linter.Config[] =>
  configs.map(config => ({...config, files}))

// sonarjs is ESM and exposes a named `configs` export. promise and security are
// CommonJS `export =` plugins: ESLint loads this file through jiti's CJS path,
// where their named `configs` exports resolve, but a native ESM named import is
// not reliable because cjs-module-lexer cannot statically detect them. The
// `flatPlugin` cast stays because @types/eslint 9 (pulled in by
// @types/eslint-plugin-promise) does not assign to ESLint 10's plugin type.
const flatPlugin = (plugin: unknown): ESLint.Plugin => plugin as ESLint.Plugin
const plugins: Record<string, ESLint.Plugin> = {
  promise: flatPlugin(promise),
  security: flatPlugin(security),
  jsdoc: flatPlugin(jsdoc),
  sonarjs: flatPlugin(sonarjs)
}
const promiseRecommended = promiseConfig['flat/recommended']
const securityRecommended = securityConfigs.recommended
const sonarjsRecommended = sonarjsConfigs.recommended
const typed = ['packages/*/src/**/*.{ts,mts}', 'packages/*/test/**/*.{ts,mts}', 'e2e/**/*.{ts,mts}']
// Every published `exports` target, so a new public entry cannot skip JSDoc.
const publicApiFiles = publicEntryFiles(fileURLToPath(new URL('.', import.meta.url)))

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
      '**/.tmp-*/**',
      '**/*.d.ts',
      // The adapter's client declarations are a hand-written public entry.
      '!packages/vite-bmplugin/client.d.ts',
      '**/src/gen/**'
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
    // The testbed client reads testbed-owned ready/token files and spawns a
    // testbed process by design; paths come from the caller or ready records.
    files: ['packages/plugin-testbed-client/src/**/*.ts', 'packages/plugin-testbed-client/test/helpers/**/*.{ts,mjs}'],
    rules: {
      'security/detect-child-process': 'off',
      'security/detect-non-literal-fs-filename': 'off',
      'sonarjs/hashing': 'off',
      'sonarjs/no-os-command-from-path': 'off'
    }
  },
  {
    // RFC 6455 frame decoding and the in-memory stub host are single-pass
    // protocol state machines whose branches mirror the wire format.
    files: ['packages/plugin-testbed-client/src/ws.ts', 'packages/plugin-testbed-client/test/helpers/stub-server.ts'],
    rules: {
      'sonarjs/cognitive-complexity': 'off'
    }
  },
  {
    // The standard-view extractor is a recursive AST interpreter: one branch
    // per node kind is the algorithm, not accidental nesting. Splitting the
    // switch tables into more functions would not make the node handling
    // easier to follow, so the complexity metric does not apply here.
    files: ['packages/vite-bmplugin/src/standard/extract.ts'],
    rules: {
      'sonarjs/cognitive-complexity': 'off'
    }
  },
  {
    // Every export from a published entry and every member of an exported type
    // must carry JSDoc; see section 1.1 of the adapter design.
    files: publicApiFiles,
    plugins: {jsdoc: flatPlugin(jsdoc)},
    rules: {
      'jsdoc/require-jsdoc': [
        'error',
        {
          enableFixer: false,
          require: {
            ArrowFunctionExpression: false,
            ClassDeclaration: false,
            ClassExpression: false,
            FunctionDeclaration: false,
            FunctionExpression: false,
            MethodDefinition: false
          },
          contexts: [
            'ExportNamedDeclaration > FunctionDeclaration',
            'ExportNamedDeclaration > TSDeclareFunction',
            'ExportNamedDeclaration > ClassDeclaration',
            'ExportNamedDeclaration > TSInterfaceDeclaration',
            'ExportNamedDeclaration > TSTypeAliasDeclaration',
            'ExportNamedDeclaration > VariableDeclaration',
            'ExportNamedDeclaration TSInterfaceDeclaration TSPropertySignature',
            'ExportNamedDeclaration TSInterfaceDeclaration TSMethodSignature',
            'ExportNamedDeclaration TSTypeAliasDeclaration TSPropertySignature',
            'ExportNamedDeclaration TSTypeAliasDeclaration TSMethodSignature'
          ]
        }
      ]
    }
  },
  {
    // Test fixtures and build scripts read paths and launch tools by design.
    files: ['**/*.test.{ts,mts,mjs}', 'e2e/**/*.{ts,mts}', 'scripts/**/*.ts', 'packages/*/bench/**/*.ts'],
    rules: {
      'security/detect-child-process': 'off',
      'security/detect-non-literal-fs-filename': 'off',
      'sonarjs/code-eval': 'off',
      'sonarjs/no-os-command-from-path': 'off'
    }
  }
)
