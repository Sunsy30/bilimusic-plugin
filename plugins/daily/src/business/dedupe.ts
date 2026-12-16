/** Deterministic de-duplication helpers shared by matching, search and playback. */

/** Keeps the first item for each key, preserving input order. */
export function uniqueBy<T>(items: readonly T[], keyOf: (item: T) => string | undefined): T[] {
  const seen = new Set<string>()
  const output: T[] = []
  for (const item of items) {
    const key = keyOf(item)
    if (key === undefined || key === '') {
      output.push(item)
      continue
    }
    if (seen.has(key)) continue
    seen.add(key)
    output.push(item)
  }
  return output
}

export function dedupeSearchItems<T extends {candidate: string}>(
  seenCandidates: ReadonlySet<string> | readonly string[],
  items: readonly T[]
): {items: T[]; candidates: string[]} {
  const seen = new Set<string>(seenCandidates)
  const output: T[] = []
  for (const item of items) {
    if (seen.has(item.candidate)) continue
    seen.add(item.candidate)
    output.push(item)
  }
  return {items: output, candidates: [...seen]}
}

export function dedupeResolvedTracks<T>(
  entries: readonly T[],
  refOf: (entry: T) => string,
  sourceKeyOf: (entry: T) => string
): T[] {
  const references = new Set<string>()
  const sources = new Set<string>()
  const output: T[] = []
  for (const entry of entries) {
    const ref = refOf(entry)
    const source = sourceKeyOf(entry)
    if (references.has(ref) || sources.has(source)) continue
    references.add(ref)
    sources.add(source)
    output.push(entry)
  }
  return output
}
