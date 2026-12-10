/**
 * The one formatting layer for numbers, times and durations (UI audit J8-F19, D3).
 *
 * Before it, the same fact was printed four ways: a promote time as "4:02 PM" (a bare local time
 * of day, no date, no zone) beside a JDBC `last_refreshed` in UTC; row counts as `1.000` or `1,000`
 * by whichever `toLocaleString` the author reached for; "5m ago", "5 min ago" and "5 min" for the
 * same age. A reader comparing two numbers cannot tell a difference of data from a difference of
 * formatting. Every view now goes through here, and `eslint.config.js` bans the locale-dependent
 * and wall-clock calls (`toLocale*String`, `Intl.*Format`, `getHours`…) everywhere else.
 *
 * Decisions, each of which a reviewer might be tempted to "simplify" back:
 *
 * - **A time always says its zone, and its day.** "30 Sep 2026, 16:02 UTC+2", never "16:02". A
 *   time of day alone cannot be compared with a value from another system or another day, which is
 *   the audit's finding. The zone is an *offset* ("UTC+2"), not an abbreviation: "CST" is three
 *   different zones, `Intl` knows "CEST" in one locale and "GMT+2" in another, and an offset reads
 *   the same on every machine. `UTC` itself is spelled "UTC", never "GMT".
 * - **Two kinds of time, both stating the zone.** An *instant* (when something happened: a promote,
 *   a refresh, an upload) is shown in the reader's own zone with a UTC hover (`<Time>`), as the
 *   Activity page always did. An *as-of* stamp (when an answer on screen was read) is UTC, as the
 *   administration area always printed it — an owner pastes it into a ticket — and drops its day
 *   when it is today (`formatAsOf`).
 * - **Month names are spelt here**, not taken from `Intl`, whose short month differs between
 *   runtimes ("Sep" / "Sept") and would make a test pass on one machine and fail on another.
 * - **Numbers are pinned to `en-US` grouping.** The UI is English; an unpinned `toLocaleString()`
 *   renders "2.100.000" on a Spanish OS beside copy that says "rows". A count that is an estimate
 *   says so (`formatEstimate`, R5), and an absent number is an em-dash, never "NaN" or "0".
 * - **No wall-clock threshold lives in a test**: every function that reads "now" takes it as a
 *   parameter.
 */

/** What a caller may hand over as a moment: the ISO strings the API sends, epoch millis, a Date. */
export type When = string | number | Date

const DASH = '—'

function toMillis(at: When): number {
  return at instanceof Date ? at.getTime() : typeof at === 'number' ? at : Date.parse(at)
}

// ── Numbers ─────────────────────────────────────────────────────────────────

const countFormat = new Intl.NumberFormat('en-US')

/** A whole number with thousands separators: `1,234,567`. Absent or non-finite is an em-dash. */
export function formatCount(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) ? countFormat.format(n) : DASH
}

/**
 * "1 row", "3 rows". The count is printed as is, not grouped: it counts words in a sentence, and
 * the sentences that use it were written, and are pinned, that way.
 */
export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`
}

/** A count that is an estimate says so with a tilde (R5): `~1,200`. Absent is an em-dash. */
export function formatEstimate(n: number | null | undefined): string {
  return typeof n === 'number' && Number.isFinite(n) ? `~${countFormat.format(n)}` : DASH
}

/**
 * A count shortened for a label or an axis: `999`, `1.2k`, `12k`, `3.4M`. Exact below a thousand —
 * the difference between 3 and 30 is the point of a small count — and a value that rounds up to
 * the next unit moves into it (999,999 is `1M`, not `1000k`).
 */
export function formatCompact(n: number): string {
  if (!Number.isFinite(n)) return DASH
  const abs = Math.abs(n)
  if (abs >= 1_000_000 || +(abs / 1000).toFixed(abs < 10_000 ? 1 : 0) >= 1000) {
    return `${+(n / 1_000_000).toFixed(1)}M`
  }
  if (abs >= 1_000) return `${+(n / 1_000).toFixed(abs < 10_000 ? 1 : 0)}k`
  return Number.isInteger(n) ? String(n) : String(+n.toFixed(2))
}

/** A number with fixed decimals, or an em-dash when the metric is missing (J3-F9: never a crash). */
export function formatDecimal(n: number | null | undefined, digits = 2): string {
  return typeof n === 'number' && Number.isFinite(n) ? n.toFixed(digits) : DASH
}

/** A 0–1 fraction as a percentage — `formatPercent(0.0123, 1)` is `1.2%` — or an em-dash. */
export function formatPercent(fraction: number | null | undefined, digits = 1): string {
  return typeof fraction === 'number' && Number.isFinite(fraction) ? `${(fraction * 100).toFixed(digits)}%` : DASH
}

/**
 * Bytes in binary units: `512 B`, `1.5 KB`, `3.0 GB`.
 *
 * Zero is an em-dash by default — a member who ran nothing has no volume, which is a different
 * statement from having moved an empty result. A file the user is about to upload is a real size
 * even at zero: pass `zero: '0 B'`.
 */
export function formatBytes(n: number, options: { zero?: string } = {}): string {
  if (n === 0) return options.zero ?? DASH
  if (!Number.isFinite(n) || n < 0) return DASH
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let value = n
  let unit = 0
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024
    unit += 1
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`
}

// ── Durations ───────────────────────────────────────────────────────────────

/** An engine timing, exact: `35 ms`, `19,812 ms`. For the workbench, where the figure is the point. */
export function formatMs(ms: number): string {
  return `${formatCount(Math.round(ms))} ms`
}

/**
 * A duration for a person, never "75.0 s": `2 min 5 s`, `1 h 3 min`.
 *
 * Two regimes for what is under a minute, because two different things are timed. A *job* ran for
 * as long as it ran and sub-second precision is noise, so the default is coarse: `< 1 s`, `42 s`.
 * A *measured round trip* is the figure itself, so `fine` says `412 ms` and `1.2 s`.
 */
export function formatDuration(ms: number, options: { fine?: boolean } = {}): string {
  if (!Number.isFinite(ms) || ms < 0) return DASH
  if (options.fine) {
    if (ms < 1000) return `${Math.round(ms)} ms`
    if (ms < 59_950) return `${+(ms / 1000).toFixed(1)} s`
  } else {
    if (ms < 1000) return '< 1 s'
    if (ms < 60_000) return `${Math.floor(ms / 1000)} s`
  }
  const totalSeconds = options.fine ? Math.round(ms / 1000) : Math.floor(ms / 1000)
  const hours = Math.floor(totalSeconds / 3600)
  const minutes = Math.floor((totalSeconds % 3600) / 60)
  const seconds = totalSeconds % 60
  if (hours > 0) return minutes > 0 ? `${hours} h ${minutes} min` : `${hours} h`
  return seconds > 0 ? `${minutes} min ${seconds} s` : `${minutes} min`
}

/** How old something is, never more precise than a reader needs: `less than a minute`, `12 min`, `5 h`, `3 days`. */
export function formatAge(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000))
  if (minutes < 1) return 'less than a minute'
  if (minutes < 60) return `${minutes} min`
  const hours = Math.floor(minutes / 60)
  if (hours < 48) return `${hours} h`
  return `${Math.floor(hours / 24)} days`
}

// ── Times ───────────────────────────────────────────────────────────────────

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

interface Fields {
  year: string
  month: number
  day: string
  hour: string
  minute: string
  second: string
  zone: string
}

const zoneFormats = new Map<string, Intl.DateTimeFormat>()

function zoneFormat(timeZone: string | undefined): Intl.DateTimeFormat {
  const key = timeZone ?? ''
  let format = zoneFormats.get(key)
  if (!format) {
    format = new Intl.DateTimeFormat('en-GB', {
      timeZone,
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'shortOffset',
    })
    zoneFormats.set(key, format)
  }
  return format
}

/**
 * "GMT+2" → "UTC+2"; "GMT" and "GMT+0" (what `UTC` itself yields in some ICU builds) → "UTC": the
 * offset, spelt the way the rest of the page spells UTC. ICU may print a true minus sign.
 */
function offsetLabel(shortOffset: string): string {
  const offset = shortOffset.replace('−', '-')
  return /^GMT([+-]0(:00)?)?$/.test(offset) ? 'UTC' : offset.replace(/^GMT/, 'UTC')
}

function fieldsOf(millis: number, timeZone: string | undefined): Fields {
  const parts: Record<string, string> = {}
  for (const p of zoneFormat(timeZone).formatToParts(new Date(millis))) parts[p.type] = p.value
  return {
    year: parts.year,
    month: Number(parts.month),
    day: String(Number(parts.day)),
    hour: parts.hour,
    minute: parts.minute,
    second: parts.second,
    zone: offsetLabel(parts.timeZoneName ?? 'UTC'),
  }
}

/** The raw input, for a value that is not a date: better the reader sees it than "Invalid Date". */
function unreadable(at: When): string {
  return typeof at === 'string' ? at : DASH
}

export interface ZoneOption {
  /** An IANA zone to print in (default: the reader's own). For tests and for "in UTC". */
  timeZone?: string
}

/**
 * An instant with its day and its zone: `30 Sep 2026, 16:02 UTC+2`. The reader's zone unless
 * `timeZone` says otherwise. An unreadable string is handed back as it came.
 */
export function formatDateTime(at: When, options: ZoneOption = {}): string {
  const millis = toMillis(at)
  if (Number.isNaN(millis)) return unreadable(at)
  const f = fieldsOf(millis, options.timeZone)
  return `${f.day} ${MONTHS[f.month - 1]} ${f.year}, ${f.hour}:${f.minute} ${f.zone}`
}

/** A calendar day: `30 Sep 2026`, in the reader's zone unless `timeZone` says otherwise. */
export function formatDate(at: When, options: ZoneOption = {}): string {
  const millis = toMillis(at)
  if (Number.isNaN(millis)) return unreadable(at)
  const f = fieldsOf(millis, options.timeZone)
  return `${f.day} ${MONTHS[f.month - 1]} ${f.year}`
}

/**
 * `2026-09-30 14:02:11 UTC` — what an owner quotes in a ticket, and the hover on every instant.
 * `seconds: false` drops them for a moment set to the minute, such as a licence's expiry:
 * `2026-09-30 14:02 UTC`.
 */
export function formatUtc(at: When, options: { seconds?: boolean } = {}): string {
  const millis = toMillis(at)
  if (Number.isNaN(millis)) return unreadable(at)
  const iso = new Date(millis).toISOString()
  return `${iso.slice(0, 10)} ${iso.slice(11, options.seconds === false ? 16 : 19)} UTC`
}

/**
 * The hover on a time shown as an age ("5 min ago"): the instant in the reader's zone and in UTC,
 * so an owner can quote either. A reader already in UTC gets it once.
 */
export function formatInstantTitle(at: When): string {
  const local = formatDateTime(at)
  return local.endsWith(' UTC') ? formatUtc(at) : `${local} · ${formatUtc(at)}`
}

/**
 * When an answer on screen was read, in the one "as of" convention (J8-F19): UTC with the zone
 * stated, and the day when the read was not today (the year when not this year), so a tab left
 * open overnight never passes yesterday's read off as this afternoon's. `14:02 UTC`,
 * `30 Sep 14:02 UTC`, `31 Dec 2025 23:59 UTC`; `seconds` adds `:11` for a probe that repeats.
 */
export function formatAsOf(at: When, options: { seconds?: boolean; now?: number } = {}): string {
  const millis = toMillis(at)
  if (Number.isNaN(millis)) return unreadable(at)
  const d = new Date(millis)
  const pad = (n: number) => String(n).padStart(2, '0')
  const clock = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}${options.seconds ? `:${pad(d.getUTCSeconds())}` : ''} UTC`
  const today = new Date(options.now ?? Date.now())
  if (d.toISOString().slice(0, 10) === today.toISOString().slice(0, 10)) return clock
  const day = `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`
  return d.getUTCFullYear() === today.getUTCFullYear() ? `${day} ${clock}` : `${day} ${d.getUTCFullYear()} ${clock}`
}

/**
 * A coarse "how long ago": `just now`, `5 min ago`, `3 h ago`, `2 d ago`. Past a month the shape of
 * the number stops being useful and the date itself takes over.
 *
 * An instant ahead of the clock reads `just now`, because every caller names something that
 * already happened (a job's start, a last sign-in, a run) and the browser's clock is the one that
 * is behind the server's: a three-minute skew used to print "started in 3 min" on a job that had
 * just begun. A caller that really names the future — a next scheduled run — says so with
 * `{ future: true }` and gets `in 5 min`.
 *
 * `null` means the thing genuinely has not happened — a token never presented, a member who has
 * not signed in since Aran started recording. "never" is the answer, not missing data, so it must
 * not render as an em-dash the way an inapplicable cell does. An unreadable value is "never" too.
 */
export function formatRelative(
  at: When | null | undefined,
  now: number = Date.now(),
  options: { future?: boolean } = {},
): string {
  if (at === null || at === undefined || at === '') return 'never'
  const millis = toMillis(at)
  if (Number.isNaN(millis)) return 'never'
  const ahead = millis > now
  if (ahead && !options.future) return 'just now'
  const minutes = Math.floor(Math.abs(now - millis) / 60_000)
  if (minutes < 1) return 'just now'
  const hours = Math.floor(minutes / 60)
  const days = Math.floor(hours / 24)
  const span = minutes < 60 ? `${minutes} min` : hours < 24 ? `${hours} h` : days < 30 ? `${days} d` : null
  if (span === null) return formatDate(millis)
  return ahead ? `in ${span}` : `${span} ago`
}

/** The reader's zone as its IANA name — what the page says its instants are in. */
export function zoneName(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'local time'
  } catch {
    return 'local time'
  }
}
