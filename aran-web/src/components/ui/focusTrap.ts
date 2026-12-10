import type React from 'react';

/**
 * The modal focus contract's shared half: which elements a Tab can reach inside a panel, and the
 * wrap that keeps Tab inside it. Used by `Dialog` and by the workbench's narrow-screen drawer — a
 * panel that must stay mounted while it is closed (the e2e suite reads the schema list inside it
 * in either state), so it cannot be a `Dialog` itself, and must not grow a second copy of this.
 * `Table` reads the same selector for a row's first control.
 */
export const FOCUSABLE =
  'a[href], button:not([disabled]), textarea:not([disabled]), input:not([disabled]), select:not([disabled]), [tabindex]:not([tabindex="-1"])';

/**
 * The Tab stops inside `panel`, in order. Excludes what a Tab never lands on — tabindex -1 (a
 * roving tablist's other tabs, a pointer-only ×) and anything under `hidden` (an inactive pane) —
 * because a wrap keyed on an element Tab cannot reach never fires, and focus escapes.
 */
export function tabStops(panel: HTMLElement): HTMLElement[] {
  return Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE))
    .filter((el) => el.tabIndex >= 0 && !el.closest('[hidden]'));
}

const isRadio = (el: HTMLElement): el is HTMLInputElement => el instanceof HTMLInputElement && el.type === 'radio';

/**
 * Where focus lands when a panel opens: its first Tab stop — except that a radio group is entered
 * on its checked radio (WAI-ARIA APG), and a group with none checked is skipped for the first
 * control that is not a radio, so opening never parks focus on an unchecked choice that Space or
 * an arrow key would then make (review 2 of C4: the account panel opened on "Light, not checked").
 */
export function initialStop(panel: HTMLElement): HTMLElement | null {
  const stops = tabStops(panel);
  const first = stops[0];
  if (!first || !isRadio(first)) return first ?? null;
  const checked = stops.find((el) => isRadio(el) && el.name === first.name && el.checked);
  return checked ?? stops.find((el) => !isRadio(el)) ?? first;
}

/** Tab past the last stop goes to the first, Shift+Tab before the first to the last. */
export function trapTab(e: React.KeyboardEvent, panel: HTMLElement | null): void {
  if (e.key !== 'Tab' || !panel) return;
  const stops = tabStops(panel);
  if (stops.length === 0) return;
  const first = stops[0];
  const last = stops[stops.length - 1];
  if (e.shiftKey && document.activeElement === first) {
    e.preventDefault();
    last.focus();
  } else if (!e.shiftKey && document.activeElement === last) {
    e.preventDefault();
    first.focus();
  }
}
