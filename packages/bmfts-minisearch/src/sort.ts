/**
 * Compares two document ids in Unicode code point order. For well-formed
 * strings this matches UTF-8 byte order; an unpaired surrogate compares as its
 * own UTF-16 code unit value. The order is locale-independent and does not
 * depend on the default UTF-16 code unit comparison of JavaScript strings.
 *
 * @param left - First id.
 * @param right - Second id.
 * @returns A negative number, zero or a positive number when `left` sorts
 * before, equal to or after `right`.
 */
export function compareIds(left: string, right: string): number {
  let leftIndex = 0
  let rightIndex = 0
  while (leftIndex < left.length && rightIndex < right.length) {
    const leftPoint = codePointAt(left, leftIndex)
    const rightPoint = codePointAt(right, rightIndex)
    if (leftPoint.value !== rightPoint.value) return leftPoint.value < rightPoint.value ? -1 : 1
    leftIndex += leftPoint.length
    rightIndex += rightPoint.length
  }
  if (leftIndex < left.length) return 1
  if (rightIndex < right.length) return -1
  return 0
}

function codePointAt(text: string, index: number): {value: number; length: 1 | 2} {
  const first = text.charCodeAt(index)
  if (first >= 0xd800 && first <= 0xdbff && index + 1 < text.length) {
    const second = text.charCodeAt(index + 1)
    if (second >= 0xdc00 && second <= 0xdfff) {
      return {value: ((first - 0xd800) << 10) + (second - 0xdc00) + 0x10000, length: 2}
    }
  }
  return {value: first, length: 1}
}
