/** The time, for event handlers, timers and lazy state initialisers — never read during render. */
export function wallClock(): number {
  return Date.now();
}
