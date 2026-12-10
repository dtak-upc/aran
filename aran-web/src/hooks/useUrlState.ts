import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useSearchParams } from 'react-router-dom';

/**
 * One query parameter as page state (UI audit J8-P5, J8-F16: "the URL carries object, tab, filter
 * and project"). A list's search, kind filter and sort, or a page's tab, kept in the address so a
 * reload, a shared link or the back button returns the same view — the Catalog Explorer and
 * BigQuery console convention.
 *
 * Writes replace the history entry rather than pushing one: typing a search or switching a tab is
 * not a navigation, and Back should leave the page, not undo keystrokes. A value equal to the
 * default is removed, so an untouched page keeps a clean address. Other parameters are kept.
 *
 * For a choice made by a click (a filter chip, a sort, a tab, an open panel). Never for a text box:
 * a value that arrives through a navigation drops keystrokes — {@link useUrlText}.
 */
export function useUrlState(key: string, fallback = ''): [string, (next: string) => void] {
  const [params, setParams] = useSearchParams();
  const value = params.get(key) ?? fallback;
  const set = useCallback(
    (next: string) => {
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          if (next === fallback || next === '') out.delete(key);
          else out.set(key, next);
          return out;
        },
        { replace: true },
      );
    },
    [key, fallback, setParams],
  );
  return [value, set];
}

/**
 * Several parameters changed in one write, the rest kept. {@link useUrlState}'s setters each read the
 * address as it was at the last render, so two of them called in one event overwrite each other and
 * only the last takes effect; "clear every filter" is one change to the address, not five.
 */
export function useUrlParams(): (changes: Record<string, string>) => void {
  const [, setParams] = useSearchParams();
  return useCallback(
    (changes: Record<string, string>) => {
      setParams(
        (prev) => {
          const out = new URLSearchParams(prev);
          for (const [key, value] of Object.entries(changes)) {
            if (value === '') out.delete(key);
            else out.set(key, value);
          }
          return out;
        },
        { replace: true },
      );
    },
    [setParams],
  );
}

/** How long a text box waits after the last keystroke before writing the address. */
export const URL_TEXT_DELAY_MS = 200;

/**
 * A text box's value mirrored into one query parameter — the lists' search boxes. Unlike
 * {@link useUrlState}, the box is driven by local state, and the address follows it.
 *
 * **Why not useUrlState**: React Router applies every navigation inside `startTransition`, and a
 * controlled input whose value comes from a transition update is reset by React to the old value
 * after each keystroke — the next key lands on the stale text. Typing "semantic" at ordinary speed
 * on a busy page came out as "enic" (C4 review). React's own rule: an input's value must be
 * updated synchronously. So the text lives here; the address gets it once typing pauses (a
 * replace, like every list-state write), and a value the address gets from elsewhere — Back,
 * Forward, a link — replaces the text. GitHub's and Databricks' list filters keep the same split.
 *
 * A write scheduled on one page is dropped if the page changed before it fired (a row clicked
 * mid-word): the address is not this box's to write any more.
 */
export function useUrlText(key: string, delayMs = URL_TEXT_DELAY_MS): [string, (next: string) => void] {
  const [urlValue, setUrlValue] = useUrlState(key);
  const { pathname } = useLocation();
  const [text, setText] = useState(urlValue);
  /** The address's value as last seen, so a write is skipped when it already says the same. */
  const seen = useRef(urlValue);
  /** Values written but not yet shown by the address: its catching up is not news to adopt. */
  const pending = useRef<string[]>([]);
  const latest = useRef({ setUrlValue, pathname });
  useEffect(() => {
    latest.current = { setUrlValue, pathname };
  });

  useEffect(() => {
    seen.current = urlValue;
    const mine = pending.current.indexOf(urlValue);
    if (mine >= 0) {
      pending.current = pending.current.slice(mine + 1);
      return;
    }
    pending.current = [];
    setText(urlValue);
  }, [urlValue]);

  useEffect(() => {
    if (text === seen.current) return;
    const page = latest.current.pathname;
    const t = setTimeout(() => {
      if (latest.current.pathname !== page) return;
      pending.current.push(text);
      latest.current.setUrlValue(text);
    }, delayMs);
    return () => clearTimeout(t);
  }, [text, delayMs]);

  return [text, setText];
}

/**
 * The search string with one parameter set (or removed, for ''), the rest kept — for a link that
 * opens something on the same page (`?repo=<id>`) without dropping the list's filter and sort.
 */
export function searchWith(search: string, key: string, value: string): string {
  const out = new URLSearchParams(search);
  if (value === '') out.delete(key);
  else out.set(key, value);
  const s = out.toString();
  return s ? `?${s}` : '';
}

/** A parameter limited to known values; anything else in the address reads as the fallback. */
export function useUrlChoice<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (next: T) => void] {
  const [raw, set] = useUrlState(key, fallback);
  const value = (allowed as readonly string[]).includes(raw) ? (raw as T) : fallback;
  return [value, set as (next: T) => void];
}
