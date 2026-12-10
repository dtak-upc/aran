/**
 * The stacking order, one scale for the whole app (UI audit J8-F20: fifteen hand-rolled overlays
 * each picked a z-index — 40, 50, 55, 60 — so which one won depended on who wrote it last).
 *
 * Literal class strings, so Tailwind sees them in this file. Anchored panels (`Popover`, `Menu`)
 * take `overlay` inside their own positioned wrapper, which puts them above the page and, opened
 * inside a dialog, above that dialog's content.
 *
 * Every dialog's backdrop is `fixed inset-0 z-50` — `overlay` — whatever it holds: the command
 * palette and the local graph used to sit at 60 and 55. That literal pair is also a compatibility
 * contract: a `div.fixed.z-50` locator written against an older dialog keeps resolving (UI audit
 * §5.4 C4; `Dialog.dom.test.tsx` pins it).
 */
export const LAYER = {
  /** The top bar. */
  chrome: 'z-30',
  /** The navigation rail, above the top bar's shadow. */
  rail: 'z-40',
  /** Dialogs, sheets, popovers and menus. */
  overlay: 'z-50',
  /**
   * Page-level notices that must stay readable over an open dialog: the session-ended banner and
   * the password-change outcome. The Toast stays on `overlay`, under a dialog that is open: a
   * persistent error toast in the corner would otherwise cover a large dialog's own buttons, and a
   * dialog shows its own errors (ConfirmDialog's `error`).
   */
  notice: 'z-[70]',
  /** The page-loading bar. */
  progress: 'z-[80]',
  /** The skip link, when focused. */
  skipLink: 'z-[90]',
} as const;
