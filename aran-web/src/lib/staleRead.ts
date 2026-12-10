import { formatAsOf } from './format'

/**
 * What a view may say about a cached answer that a background re-read failed to confirm (review
 * of UI Tier C7). TanStack keeps the last data when a re-read fails, so the numbers stay on
 * screen; a notice beside them saying they "could not be loaded" contradicts what is shown, and
 * silence would pass them off as current. The numbers may stay only with their age.
 */

/** "Showing what was read at 14:32 UTC." — the sentence under a failed refresh of numbers kept on screen. */
export function shownFromReadAt(updatedAt: number, now: number = Date.now()): string {
  return `Showing what was read at ${formatAsOf(updatedAt, { now })}.`
}
