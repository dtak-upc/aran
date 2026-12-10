import { useSyncExternalStore } from 'react'

/**
 * How the shell fits the window — one table, read by the rail, the top bar and the tests (UI audit
 * J8-F15, J7-F22, J6-F23, D1).
 *
 * Before it, the 224 px rail never collapsed: on a 1280 px laptop the dataset list lost its
 * actions, and at 390 px the main column was 166 px wide. Databricks collapses its navigation and
 * so does Snowsight; the rule is theirs.
 *
 * - **`full`** (≥ 1280 px, Tailwind `xl`): the labelled rail, 224 px — the layout every screen was
 *   designed at, and the Playwright suite's default viewport.
 * - **`icons`** (768–1279 px): a 56 px icon rail. Every link keeps its accessible name and a
 *   tooltip; the main column gets the 168 px back.
 * - **`drawer`** (< 768 px): no rail. A menu button in the top bar opens the navigation as a modal
 *   sheet (focus trapped, Escape closes, focus returns to the button).
 *
 * **The declared minimum width is 320 CSS px** (`APP_MIN_WIDTH`): WCAG 2.2 1.4.10 Reflow's own
 * reference width. Down to it every page reads and operates without page-level horizontal
 * scrolling — a table, the schema graph and the query editor scroll *inside* their own box, which
 * 1.4.10 allows. Below 320 px the shell stops shrinking and the page scrolls sideways rather than
 * crushing its content. The Alignments graph and the Query workbench are designed for a pointer
 * and a wide window; below 768 px they are usable to read and to run a query, not to author in.
 */
export const BREAKPOINTS = { drawer: 768, rail: 1280 } as const

export const APP_MIN_WIDTH = 320

export type ShellMode = 'full' | 'icons' | 'drawer'

/** The shell's mode at a window width. Pure; `useShellMode` is its live form. */
export function shellModeFor(width: number): ShellMode {
  if (width >= BREAKPOINTS.rail) return 'full'
  if (width >= BREAKPOINTS.drawer) return 'icons'
  return 'drawer'
}

const RAIL_QUERY = `(min-width: ${BREAKPOINTS.rail}px)`
const DRAWER_QUERY = `(min-width: ${BREAKPOINTS.drawer}px)`

function queries(): MediaQueryList[] | null {
  try {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return null
    return [window.matchMedia(RAIL_QUERY), window.matchMedia(DRAWER_QUERY)]
  } catch {
    return null
  }
}

function subscribe(onChange: () => void): () => void {
  const lists = queries()
  if (!lists) return () => {}
  for (const list of lists) list.addEventListener?.('change', onChange)
  return () => {
    for (const list of lists) list.removeEventListener?.('change', onChange)
  }
}

/** Without `matchMedia` (a test, a prerender) the shell is the full one: the layout screens were built at. */
function snapshot(): ShellMode {
  const lists = queries()
  if (!lists) return 'full'
  const [rail, drawer] = lists
  return rail.matches ? 'full' : drawer.matches ? 'icons' : 'drawer'
}

/** The shell's current mode, following the window as it is resized or rotated. */
export function useShellMode(): ShellMode {
  return useSyncExternalStore(subscribe, snapshot, () => 'full')
}
