/** Name of a merged standard UI module inside a view directory. */
export const standardModulePattern = /^ui\.(?:ts|tsx|jsx|js)$/u

const flatStandardPattern = /^[^.].*\.(?:tsx|jsx)$/u
const testModulePattern = /\.(?:test|spec)\.(?:tsx|jsx)$/u

/** Whether `name` is a merged standard UI module (`ui.tsx` and friends). */
export function isStandardModule(name: string): boolean {
  return standardModulePattern.test(name)
}

/**
 * Whether `name` is a flat standard view at the views root. Colocated tests and
 * underscore-prefixed scratch files follow the directory ignore rules instead.
 */
export function isFlatStandardModule(name: string): boolean {
  return flatStandardPattern.test(name) && !testModulePattern.test(name) && !name.startsWith('_')
}
