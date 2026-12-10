/**
 * Keystrokes the way a browser delivers them to a busy page: one native `input` event per key, back
 * to back, with nothing flushing React between them.
 *
 * user-event cannot show a dropped keystroke. It wraps every event in `act()`, which renders every
 * pending update — transitions included — before the next key, so an input whose value arrives
 * through a transition (a router navigation) looks perfectly controlled under it. In a browser the
 * transition has not rendered when the next key lands, React has already reset the field to the old
 * value, and the key is typed into stale text: "abcdefghijklmnop" came out as "p" (C4 review). This
 * dispatches outside `act()` so that ordering is what the test sees.
 *
 * Each key is typed onto whatever the field holds at that moment, as a browser would.
 */
export async function typeFast(input: HTMLInputElement, text: string, opts: { clearFirst?: boolean } = {}): Promise<void> {
  const g = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
  const before = g.IS_REACT_ACT_ENVIRONMENT;
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  g.IS_REACT_ACT_ENVIRONMENT = false;
  try {
    input.focus();
    if (opts.clearFirst) {
      setValue.call(input, '');
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    for (const ch of text) {
      setValue.call(input, input.value + ch);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    // Let whatever was scheduled (transitions, effects) run before the caller asserts.
    await new Promise((resolve) => setTimeout(resolve, 50));
  } finally {
    g.IS_REACT_ACT_ENVIRONMENT = before;
  }
}
