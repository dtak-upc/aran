import { describe, expect, it } from 'vitest'
import {
  formatAge, formatAsOf, formatBytes, formatCompact, formatCount, formatDate, formatDateTime, formatDecimal,
  formatDuration, formatEstimate, formatMs, formatPercent, formatRelative, formatUtc, plural,
} from './format'

describe('numbers (D3)', () => {
  it('groups thousands the same on every machine, and says nothing for an absent number', () => {
    expect(formatCount(2_100_000)).toBe('2,100,000')
    expect(formatCount(0)).toBe('0')
    expect(formatCount(null)).toBe('—')
    expect(formatCount(undefined)).toBe('—')
    expect(formatCount(Number.NaN)).toBe('—')
  })

  it('an estimate says so', () => {
    expect(formatEstimate(1234)).toBe('~1,234')
    expect(formatEstimate(null)).toBe('—')
  })

  it('shortens a count for a label, exact below a thousand', () => {
    expect(formatCompact(0)).toBe('0')
    expect(formatCompact(3)).toBe('3')
    expect(formatCompact(999)).toBe('999')
    expect(formatCompact(1000)).toBe('1k')
    expect(formatCompact(1234)).toBe('1.2k')
    expect(formatCompact(12_500)).toBe('13k')
    expect(formatCompact(4_200_000)).toBe('4.2M')
    expect(formatCompact(2.456)).toBe('2.46')
  })

  it('a value that rounds up into the next unit moves into it (999,999 is 1M, not 1000k)', () => {
    expect(formatCompact(999_999)).toBe('1M')
    expect(formatCompact(999_500)).toBe('1M')
    expect(formatCompact(999_400)).toBe('999k')
    expect(formatCompact(9_999)).toBe('10k')
  })

  it('decimals and percentages dash out a missing metric instead of crashing on it (J3-F9)', () => {
    expect(formatDecimal(0.12345)).toBe('0.12')
    expect(formatDecimal(3, 0)).toBe('3')
    expect(formatDecimal(null)).toBe('—')
    expect(formatPercent(0.0123, 1)).toBe('1.2%')
    expect(formatPercent(0.5, 2)).toBe('50.00%')
    expect(formatPercent(undefined)).toBe('—')
  })

  it('bytes climb binary units, and no volume is a dash unless it is a real zero-byte file', () => {
    expect(formatBytes(0)).toBe('—')
    expect(formatBytes(0, { zero: '0 B' })).toBe('0 B')
    expect(formatBytes(512)).toBe('512 B')
    expect(formatBytes(1536)).toBe('1.5 KB')
    expect(formatBytes(5 * 1024 * 1024)).toBe('5.0 MB')
    expect(formatBytes(4 * 1024 ** 5)).toBe('4096.0 TB')
  })
})

describe('plural', () => {
  it('prints the count as is and picks the word by it', () => {
    expect(plural(1, 'row')).toBe('1 row')
    expect(plural(0, 'row')).toBe('0 rows')
    expect(plural(1000, 'lake copy', 'lake copies')).toBe('1000 lake copies')
  })
})

describe('durations (D3)', () => {
  it('an engine timing is exact', () => {
    expect(formatMs(35)).toBe('35 ms')
    expect(formatMs(19_812)).toBe('19,812 ms')
  })

  it('a job duration is coarse: sub-second is noise', () => {
    expect(formatDuration(900)).toBe('< 1 s')
    expect(formatDuration(42_000)).toBe('42 s')
    expect(formatDuration(59_999)).toBe('59 s')
    expect(formatDuration(185_000)).toBe('3 min 5 s')
    expect(formatDuration(120_000)).toBe('2 min')
    expect(formatDuration(3_720_000)).toBe('1 h 2 min')
    expect(formatDuration(7_200_000)).toBe('2 h')
    expect(formatDuration(-1)).toBe('—')
  })

  it('a measured round trip is the figure itself: fine below a minute, never "75.0 s"', () => {
    expect(formatDuration(412, { fine: true })).toBe('412 ms')
    expect(formatDuration(912, { fine: true })).toBe('912 ms')
    expect(formatDuration(1234, { fine: true })).toBe('1.2 s')
    expect(formatDuration(45_000, { fine: true })).toBe('45 s')
    expect(formatDuration(75_000, { fine: true })).toBe('1 min 15 s')
    expect(formatDuration(59_960, { fine: true })).toBe('1 min')
    expect(formatDuration(3_780_000, { fine: true })).toBe('1 h 3 min')
  })

  it('an age is never more precise than a reader needs', () => {
    expect(formatAge(10_000)).toBe('less than a minute')
    expect(formatAge(12 * 60_000)).toBe('12 min')
    expect(formatAge(5 * 3_600_000)).toBe('5 h')
    expect(formatAge(47 * 3_600_000)).toBe('47 h')
    expect(formatAge(3 * 86_400_000)).toBe('3 days')
  })
})

describe('times (D3, J8-F19)', () => {
  const instant = '2026-09-30T14:02:11Z'

  it('an instant says its day and its zone — never a bare time of day', () => {
    expect(formatDateTime(instant, { timeZone: 'UTC' })).toBe('30 Sep 2026, 14:02 UTC')
    expect(formatDateTime(instant, { timeZone: 'Europe/Madrid' })).toBe('30 Sep 2026, 16:02 UTC+2')
    expect(formatDateTime(instant, { timeZone: 'Asia/Kolkata' })).toBe('30 Sep 2026, 19:32 UTC+5:30')
    expect(formatDateTime(instant, { timeZone: 'America/St_Johns' })).toBe('30 Sep 2026, 11:32 UTC-2:30')
  })

  it('the zone is an offset, so a winter instant in the same city reads differently from a summer one', () => {
    expect(formatDateTime('2026-01-15T10:00:00Z', { timeZone: 'Europe/Madrid' })).toBe('15 Jan 2026, 11:00 UTC+1')
  })

  it('spells September "Sep" whatever the runtime thinks', () => {
    expect(formatDate('2026-09-04T00:00:00Z', { timeZone: 'UTC' })).toBe('4 Sep 2026')
  })

  it('midnight is 00:00, not 24:00', () => {
    expect(formatDateTime('2026-09-30T22:00:00Z', { timeZone: 'Europe/Madrid' })).toBe('1 Oct 2026, 00:00 UTC+2')
  })

  it('takes epoch millis and Dates as well as the API\'s strings', () => {
    expect(formatDateTime(Date.parse(instant), { timeZone: 'UTC' })).toBe('30 Sep 2026, 14:02 UTC')
    expect(formatDateTime(new Date(instant), { timeZone: 'UTC' })).toBe('30 Sep 2026, 14:02 UTC')
  })

  it('hands back what it cannot read rather than "Invalid Date"', () => {
    expect(formatDateTime('not a date')).toBe('not a date')
    expect(formatDate('not a date')).toBe('not a date')
    expect(formatUtc('not a date')).toBe('not a date')
    expect(formatAsOf('not a date')).toBe('not a date')
  })

  it('quotes UTC in full for a hover or a ticket', () => {
    expect(formatUtc(instant)).toBe('2026-09-30 14:02:11 UTC')
  })

  it('quotes UTC to the minute for a moment set to the minute (a licence expiry, D7)', () => {
    expect(formatUtc(instant, { seconds: false })).toBe('2026-09-30 14:02 UTC')
    expect(formatUtc('not a date', { seconds: false })).toBe('not a date')
  })

  describe('as-of', () => {
    const now = Date.parse('2026-10-01T15:00:00Z')

    it('is UTC with its zone, and drops the day only when the read was today', () => {
      expect(formatAsOf(new Date('2026-10-01T14:02:59Z'), { now })).toBe('14:02 UTC')
      expect(formatAsOf(Date.parse('2026-10-01T14:02:59Z'), { now })).toBe('14:02 UTC')
      expect(formatAsOf(new Date('2026-09-30T14:02:00Z'), { now })).toBe('30 Sep 14:02 UTC')
      expect(formatAsOf(new Date('2025-12-31T23:59:00Z'), { now })).toBe('31 Dec 2025 23:59 UTC')
    })

    it('adds the seconds for a probe that repeats', () => {
      expect(formatAsOf('2026-10-01T14:02:09Z', { now, seconds: true })).toBe('14:02:09 UTC')
    })
  })

  describe('relative', () => {
    const now = Date.parse('2026-10-01T12:00:00Z')
    const ago = (ms: number) => new Date(now - ms).toISOString()
    const MINUTE = 60_000
    const HOUR = 60 * MINUTE
    const DAY = 24 * HOUR

    it('says "never" for a thing that never happened, not a dash', () => {
      expect(formatRelative(null, now)).toBe('never')
      expect(formatRelative(undefined, now)).toBe('never')
      expect(formatRelative('not-a-date', now)).toBe('never')
    })

    it('is "just now" inside a minute, then minutes, hours and days', () => {
      expect(formatRelative(ago(30_000), now)).toBe('just now')
      expect(formatRelative(ago(5 * MINUTE), now)).toBe('5 min ago')
      expect(formatRelative(ago(59 * MINUTE), now)).toBe('59 min ago')
      expect(formatRelative(ago(3 * HOUR), now)).toBe('3 h ago')
      expect(formatRelative(ago(2 * DAY), now)).toBe('2 d ago')
      expect(formatRelative(ago(29 * DAY), now)).toBe('29 d ago')
    })

    it('takes epoch millis, as the workbench history stores them', () => {
      expect(formatRelative(now - 5 * MINUTE, now)).toBe('5 min ago')
    })

    it('reads a time still to come as "in …" only when the caller says it names the future (a next scheduled run)', () => {
      const future = { future: true }
      expect(formatRelative(new Date(now + 5 * MINUTE).toISOString(), now, future)).toBe('in 5 min')
      expect(formatRelative(new Date(now + 3 * HOUR).toISOString(), now, future)).toBe('in 3 h')
      expect(formatRelative(new Date(now + 30_000).toISOString(), now, future)).toBe('just now')
    })

    it('never says a past event is still to come: a browser clock behind the server\'s reads "just now" (clock skew)', () => {
      // A job the server started a moment ago, seen from a clock three minutes behind it.
      expect(formatRelative(new Date(now + 3 * MINUTE).toISOString(), now)).toBe('just now')
      expect(formatRelative(new Date(now + 2 * HOUR).toISOString(), now)).toBe('just now')
      // Epoch millis too, as the workbench history stores them.
      expect(formatRelative(now + 3 * MINUTE, now)).toBe('just now')
    })

    it('past a month the date itself takes over', () => {
      const old = formatRelative(ago(400 * DAY), now)
      expect(old).toMatch(/^\d{1,2} [A-Z][a-z]{2} 2025$/)
    })
  })
})
