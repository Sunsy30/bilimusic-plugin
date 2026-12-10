/** A plugin id label: lowercase start, alphanumeric/hyphen, 1-48 characters. */
function isPluginLabel(value: string): boolean {
  if (value.length === 0 || value.length > 48) return false
  const first = value.charAt(0)
  const last = value.charAt(value.length - 1)
  const isLower = (char: string): boolean => char >= 'a' && char <= 'z'
  const isLowerOrDigit = (char: string): boolean => isLower(char) || (char >= '0' && char <= '9')
  return isLower(first) && isLowerOrDigit(last) && /^[a-z0-9-]+$/u.test(value)
}

/** Matches the canonical `author.tool` manifest id. */
export function isPluginId(value: string): boolean {
  const labels = value.split('.')
  return labels.length === 2 && labels.every(isPluginLabel)
}

/** Matches a local contribution id (`^[a-z][a-z0-9_-]{0,63}$`). */
export function isLocalId(value: string): boolean {
  return /^[a-z][a-z0-9_-]{0,63}$/u.test(value)
}

/** Matches a registered tool name, `<pluginId>.<localId>`. */
export function isToolName(value: string): boolean {
  const parts = value.split('.')
  return (
    parts.length === 3 && isPluginLabel(parts[0] ?? '') && isPluginLabel(parts[1] ?? '') && isLocalId(parts[2] ?? '')
  )
}
