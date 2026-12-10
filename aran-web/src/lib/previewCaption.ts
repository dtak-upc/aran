import type { DatasetPreview } from '@/services/types'
import { formatDateTime, plural, type ZoneOption } from './format'

/**
 * What a raw preview shows, in words: how many rows, of what, and whether there are more — the
 * cap and `truncated` are measured server-side (`DatasetPreview`), never guessed here (J2-F29).
 * A JSON document that could not be read as a table comes back as its text lines (`unit:
 * 'LINES'`), and is said to be lines — "first 20 rows" over pretty-printed text was the C3 review's
 * finding.
 */
export function previewCaption(
  data: Pick<DatasetPreview, 'rows' | 'rowLimit' | 'truncated' | 'unit' | 'snapshotTakenAt'>,
  zone: ZoneOption = {},
): string {
  const n = data.rows.length
  // How old the copy is, when the server knows (J2-F29: "the snapshot taken <date>") — a sample of
  // last quarter's upload must not read as today's data. With its zone said (J4-F18).
  const snapshot = data.snapshotTakenAt
    ? `the snapshot taken ${formatDateTime(data.snapshotTakenAt, zone)}`
    : 'the current snapshot'
  if (data.unit === 'LINES') {
    const lines = plural(n, 'line')
    const what = 'of the file\u2019s text — it could not be read as a table'
    return data.truncated ? `First ${lines} ${what}; it has more.` : `All ${lines} ${what}.`
  }
  const rows = plural(n, 'row')
  if (data.truncated) return `First ${rows} of ${snapshot} — it has more.`
  if (data.rowLimit != null) return `All ${rows} of ${snapshot}.`
  return `${rows[0].toUpperCase()}${rows.slice(1)} of ${snapshot}.`
}
