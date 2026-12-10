/**
 * Operator payload fields that arrive as a JSON string from one operation (rewrite-oql) and
 * already parsed from another (run-oql). A field that cannot be read is null, never a throw: each
 * caller decides what an unreadable field means for it.
 */

/** The field's value: passed through when already parsed, else parsed; null when unreadable. */
export function wireValue<T>(raw: T | string | null | undefined): T | null {
  if (raw == null) return null
  if (typeof raw !== 'string') return raw
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** The field as a list, or null when it is missing or not one. */
export function wireList<T>(raw: unknown): T[] | null {
  if (Array.isArray(raw)) return raw as T[]
  if (typeof raw !== 'string') return null
  const v = wireValue<unknown>(raw)
  return Array.isArray(v) ? (v as T[]) : null
}
