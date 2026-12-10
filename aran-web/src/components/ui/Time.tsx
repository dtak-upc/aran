import React from 'react'
import { formatDate, formatDateTime, formatUtc, type When } from '@/lib/format'

/**
 * An instant on screen (UI audit J8-F19): its day and its zone in the text — "30 Sep 2026, 16:02
 * UTC+2" — and the same instant in UTC on hover, which is what a value from JDBC, an export or an
 * audit ticket is in. A real `<time>` element, so assistive technology and copy-paste get the ISO
 * value rather than only the formatted one.
 *
 * `precision="date"` is for a column of days ("created"), where the time of day is noise; the
 * hover still says the exact instant. A value that is not a date is shown as it came.
 */
export const Time: React.FC<{
  at: When
  precision?: 'minute' | 'date'
  className?: string
  testId?: string
}> = ({ at, precision = 'minute', className, testId }) => {
  const millis = at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at)
  if (Number.isNaN(millis)) return <span className={className} data-testid={testId}>{String(at)}</span>
  return (
    <time
      dateTime={typeof at === 'string' ? at : new Date(millis).toISOString()}
      title={formatUtc(millis)}
      className={className}
      data-testid={testId}
    >
      {precision === 'date' ? formatDate(millis) : formatDateTime(millis)}
    </time>
  )
}
