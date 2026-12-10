/**
 * Server state this tab changed, announced where the change is made — the API client — and heard
 * by the query cache (UI Tier C7, D8's frontend data layer).
 *
 * A list a view caches is only as fresh as the last thing that told the cache it moved. Leaving
 * that to each view meant the view that wrote re-read its own list and every other view kept
 * serving the old one: a promote made from Schema versions left the workbench offering the
 * previous version's classes (J8-F18). Announcing from the client's transport (`http.ts`) makes
 * the table in `lib/cacheInvalidation.ts` the one place that says what a write invalidates,
 * whichever view made it — and it has no dependency, so `http.ts` stays a transport that knows
 * nothing of the cache.
 *
 * - `schema`   — the ACTIVE schema version moved (promote, rollback).
 * - `sources`  — a repository or dataset was created, changed or deleted, or a dataset was
 *                enrolled in or removed from a model.
 * - `products` — a data product (or a cube's star products) was created or deleted.
 * - `members`  — a project member was added, given another role or removed.
 * - `role`     — the server refused a change for want of a project role: the caller's own role
 *                moved since the project list was read, so the list (which carries it) is stale.
 */
export type ServerChange = 'schema' | 'sources' | 'products' | 'members' | 'role'

type Listener = (change: ServerChange) => void

const listeners = new Set<Listener>()

export function announceServerChange(change: ServerChange): void {
  for (const listener of [...listeners]) listener(change)
}

/** Hear every announcement until the returned function is called. */
export function onServerChange(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
