import { create } from 'zustand'
import { removeStored, writeStored } from './browserStorage'

/**
 * Light/dark selection — the one place that decides it (UI audit J8-F20).
 *
 * It was decided in three: the rail toggled it, the login page wrote `localStorage` and the
 * `<html>` classes itself, and the graph canvases watched `<html>` with a MutationObserver. None
 * of them looked at the operating system, so a user whose OS is dark got the light skin until
 * they found the switch.
 *
 * The rule now: an explicit choice (the rail's switch, the login page's button) is remembered and
 * wins; with none, the theme follows `prefers-color-scheme` and keeps following it as the OS
 * changes — the macOS/Windows convention Snowsight, GitHub and Databricks follow. Applied once at
 * startup (`initTheme`, before the first render; `index.html`'s first-paint script makes the same
 * decision before any CSS), because the administration area has its own shell and never mounts
 * the rail.
 *
 * "System" is a choice too, and the way back to following the OS after flipping the switch: the
 * account panel offers Light / Dark / System, as GitHub's and Databricks' appearance settings do.
 *
 * **The key moved** (C4 review). Before C4 the theme was saved to `aran.ui.mode` on every start,
 * chosen or not, defaulting to light — so every browser that had opened Aran held a `light` nobody
 * picked, and reading it as a choice kept a dark-OS user on the light skin for good. Choices now
 * live under `aran.ui.theme`, written only by a choice. Of the old key, `dark` is honoured (with
 * light the default, it could only have been picked) and moved over; `light` is no evidence of
 * anything and is dropped.
 */

const STORAGE_KEY = 'aran.ui.theme'
const LEGACY_KEY = 'aran.ui.mode'

export type ThemeMode = 'dark' | 'light'
/** What the user asked for: a mode, or to follow the operating system. */
export type ThemePreference = ThemeMode | 'system'

/** The remembered explicit choice, or null when the user never made one. Never throws. */
export function storedTheme(): ThemeMode | null {
  try {
    const v = localStorage.getItem(STORAGE_KEY)
    if (v === 'dark' || v === 'light') return v
    const legacy = localStorage.getItem(LEGACY_KEY)
    if (legacy === null) return null
    localStorage.removeItem(LEGACY_KEY)
    if (legacy !== 'dark') return null
    localStorage.setItem(STORAGE_KEY, 'dark')
    return 'dark'
  } catch {
    return null
  }
}

function darkQuery(): MediaQueryList | null {
  try {
    return typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null
  } catch {
    return null
  }
}

/** What the operating system asks for; light when it cannot say (Field Notes is the default face). */
export function systemTheme(): ThemeMode {
  return darkQuery()?.matches ? 'dark' : 'light'
}

/** The mode to show: the explicit choice when there is one, else the OS's. */
export function resolveTheme(stored: ThemeMode | null, system: ThemeMode): ThemeMode {
  return stored ?? system
}

/** Put the mode on `<html>`. Both classes are managed together so the two can never both be present. */
function paint(mode: ThemeMode): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  root.classList.toggle('light', mode === 'light')
  root.classList.toggle('dark', mode === 'dark')
  root.style.colorScheme = mode
}

interface ThemeState {
  mode: ThemeMode
  /** Whether `mode` is the user's own choice rather than the OS's. */
  explicit: boolean
  /** An explicit choice: remembered, and the OS is no longer followed. */
  setTheme: (mode: ThemeMode) => void
  /** A mode, or 'system' to forget the choice and follow the OS again. */
  setPreference: (preference: ThemePreference) => void
}

export const useTheme = create<ThemeState>((set) => ({
  mode: resolveTheme(storedTheme(), systemTheme()),
  explicit: storedTheme() !== null,
  setTheme: (mode) => useTheme.getState().setPreference(mode),
  setPreference: (preference) => {
    if (preference === 'system') {
      // If the saved choice cannot be removed, the page still follows the OS until the next reload.
      removeStored(STORAGE_KEY)
      const mode = systemTheme()
      paint(mode)
      set({ mode, explicit: false })
      return
    }
    // A refused write still changes the class; losing the choice across reloads is the whole cost.
    writeStored(STORAGE_KEY, preference)
    paint(preference)
    set({ mode: preference, explicit: true })
  },
}))

/** The preference the controls show: the explicit mode, or 'system'. */
export function useThemePreference(): ThemePreference {
  return useTheme((s) => (s.explicit ? s.mode : 'system'))
}

/** Whether the page is dark right now — for the canvases that pick their own colours. */
export function useIsDark(): boolean {
  return useTheme((s) => s.mode === 'dark')
}

let following = false

/**
 * Called once at startup, before the first render, so no screen flashes the wrong theme; from then
 * on an OS change is followed for as long as the user has made no explicit choice.
 */
export function initTheme(): void {
  const stored = storedTheme()
  const mode = resolveTheme(stored, systemTheme())
  useTheme.setState({ mode, explicit: stored !== null })
  paint(mode)
  const query = darkQuery()
  if (!query || following) return
  following = true
  query.addEventListener?.('change', (e) => {
    if (useTheme.getState().explicit) return
    const next: ThemeMode = e.matches ? 'dark' : 'light'
    paint(next)
    useTheme.setState({ mode: next })
  })
}
