// `eslint-plugin-promise` ships no declarations; the community `@types`
// package targets ESLint 9 and conflicts with the ESLint 10 types.
declare module 'eslint-plugin-promise' {
  import type {ESLint, Linter} from 'eslint'

  const plugin: ESLint.Plugin & {configs: {'flat/recommended': {rules: Linter.RulesRecord}}}

  export default plugin
}
