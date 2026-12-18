/**
 * Toolchain versions written into generated projects. They mirror the versions
 * this monorepo builds and tests against; `pins.test.ts` fails when they drift.
 * Update both the constant and the test fixture source together.
 */
export const TOOLCHAIN_PINS = {
  node: '>=22.18',
  packageManager: 'pnpm@12.26.0',
  sdk: '1.8.0',
  ui: '1.3.0',
  preact: '11.3.0',
  tools: '1.5.0',
  viteBmplugin: '0.3.0',
  vite: '8.4.1',
  vitest: '5.1.2',
  typescript: '6.0.3',
  nodeTypes: '24.19.4'
} as const

/** Framework runtime ranges and the exact build/typecheck tool versions. */
export const FRAMEWORK_PINS = {
  react: '^19.3.1',
  reactDom: '^19.3.1',
  reactTypes: '^19.3.3',
  reactDomTypes: '^19.3.0',
  reactPlugin: '6.3.1',
  vue: '^3.5.47',
  vuePlugin: '6.1.1',
  vueTsc: '3.4.1',
  svelte: '^5.60.2',
  sveltePlugin: '7.3.3',
  svelteCheck: '4.7.9'
} as const

/** Initial version written into every generated package.json and artifact name. */
export const INITIAL_VERSION = '0.1.0'

/** Default platforms for plugins that ship executable code. */
export const DEFAULT_PLATFORMS = ['windows', 'macos', 'linux'] as const

export type PackageManager = 'pnpm' | 'npm' | 'yarn' | 'bun'

export const PACKAGE_MANAGERS: readonly PackageManager[] = ['pnpm', 'npm', 'yarn', 'bun']
