import type { ProblemDetail } from '@/services/types'
import { licenceRefusal } from './licence'

/**
 * A caught value is `unknown` — it is whatever was thrown, which need not be an
 * Error. This is the one place that decides what to show the user for it.
 */

/**
 * The fields of `ApiError` this module reads, structurally — so it stays free of the api
 * module (and keycloak behind it), which every view already imports it next to.
 */
interface ReferencedError {
  kind?: string
  correlationId?: string | null
  mayStillBeRunning?: boolean
  errorCode?: string | null
}

/** The caught value's `ApiError` fields, or null when it is not an object (a thrown null included). */
function fieldsOf(err: unknown): ReferencedError | null {
  return typeof err === 'object' && err !== null ? (err as ReferencedError) : null
}

/** `ApiError`'s kind — `cancelled`, `conflict`, `not-found`, `timeout`… — or undefined. */
export function errorKind(err: unknown): string | undefined {
  return fieldsOf(err)?.kind
}

/** The server's machine-readable code (`VERSION_CONFLICT`, `NOT_A_DRAFT`…), or null. */
export function errorCodeOf(err: unknown): string | null {
  return fieldsOf(err)?.errorCode ?? null
}

/**
 * The page stopped waiting, not the server: the request may still land, so a caller re-reads
 * before it says the action failed.
 */
export function mayStillBeRunning(err: unknown): boolean {
  return fieldsOf(err)?.mayStillBeRunning === true
}

/**
 * The reference worth quoting for this failure, or null.
 *
 * Only for the failures a user cannot explain themselves — a server fault and a request the
 * page stopped waiting for (UI audit J8-F4). A domain refusal ("No active global schema"), a
 * conflict or a cancel already says what happened; a reference there is noise.
 */
export function errorReference(err: unknown): string | null {
  if (!(err instanceof Error)) return null
  const { kind, correlationId } = err as Error & ReferencedError
  if (!correlationId) return null
  return kind === 'server' || kind === 'timeout' ? correlationId : null
}

/**
 * The person stopped it: an aborted upload, download or wait (`ApiError`'s `cancelled` kind). Their
 * own act, so a caller says a note rather than an error. Structural, like the rest of this module.
 */
export function isCancelled(err: unknown): boolean {
  return errorKind(err) === 'cancelled'
}

/**
 * A lazily loaded route chunk that no longer exists — a deploy replaced it while this tab still
 * ran the old bundle. "Try again" re-requests the same missing file forever; only a reload
 * fetches the new bundle (UI audit J8-F6).
 */
export function isChunkLoadError(error: Error): boolean {
  return error.name === 'ChunkLoadError'
    || /Failed to fetch dynamically imported module|error loading dynamically imported module|Importing a module script failed/i
      .test(error.message);
}

/**
 * A 402 licence refusal as a sentence a user can act on (UI audit J1-F6, J7-F12), from the
 * structured fields the server sends for exactly this purpose — its own detail is
 * "license limit 'maxProjects' exceeded: 3 / 3". Null for anything else. `ApiError`'s message
 * already carries this sentence (`errorFromResponse`); this reads it from a caught value whose
 * message a caller may have replaced.
 */
export function licenceLimitMessage(err: unknown): string | null {
  const caught = err as { status?: number; problem?: ProblemDetail | null } | null
  if (caught?.status !== 402 || !caught.problem) return null
  return licenceRefusal(caught.problem)
}

/** The failure's own sentence, with no reference — for surfaces that render the reference apart. */
export function errorDetail(err: unknown, fallback = 'An unexpected error occurred.'): string {
  if (err instanceof Error && err.message) return err.message;
  if (typeof err === 'string' && err) return err;
  return fallback;
}

/**
 * What to show for a failure in one line: its sentence, and the reference to quote when there
 * is one — so every toast and inline error that already goes through here carries it. The
 * server's sentence for a failure it did not anticipate already ends with the reference; it is
 * not said twice.
 */
export function errorMessage(err: unknown, fallback = 'An unexpected error occurred.'): string {
  const detail = errorDetail(err, fallback)
  const reference = errorReference(err)
  return reference && !detail.includes(reference) ? `${detail} Reference: ${reference}` : detail
}
