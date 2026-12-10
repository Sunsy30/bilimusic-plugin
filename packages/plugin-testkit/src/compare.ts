/** Compares strings by UTF-16 code units, independent of ICU or locale. */
export function compareKeys(left: string, right: string): number {
  if (left < right) return -1
  if (left > right) return 1
  return 0
}
