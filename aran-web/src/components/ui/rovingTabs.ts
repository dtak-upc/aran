/**
 * The tab a key moves to in a horizontal tab strip (WAI-ARIA APG tabs): ArrowRight and ArrowLeft
 * step and wrap, Home and End jump to the ends; null for any other key, which the strip leaves to
 * the browser. `TabList` and the strips that cannot be one (the worksheet's, whose tabs carry a
 * close button; the alignments stepper, whose tabs are tour anchors) share it, each keeping its own
 * way of moving focus.
 */
export function rovingTabIndex(key: string, index: number, count: number): number | null {
  if (count === 0) return null;
  const to = key === 'ArrowRight' ? index + 1
    : key === 'ArrowLeft' ? index - 1
      : key === 'Home' ? 0
        : key === 'End' ? count - 1
          : null;
  return to === null ? null : (to + count) % count;
}
