import js from '@eslint/js'
import globals from 'globals'
import tseslint from 'typescript-eslint'

export default tseslint.config(
  {ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**', '**/.packed/**', '**/*.d.ts']},
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    languageOptions: {ecmaVersion: 2023, sourceType: 'module', globals: {...globals.node}},
    rules: {eqeqeq: ['error', 'smart'], 'no-console': 'off'}
  }
)
