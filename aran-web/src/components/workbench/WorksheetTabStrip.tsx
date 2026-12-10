import { useRef } from 'react';
import { MAX_TABS, type WorksheetTab } from '@/lib/worksheetTabs';
import { formatCount, formatRelative } from '@/lib/format';
import { rovingTabIndex } from '@/components/ui/rovingTabs';

/**
 * The worksheet's tab strip (audit §4.3 S1) — the WAI-ARIA tabs pattern: one tab stop, Arrow
 * keys move between tabs, Home/End jump, Delete closes the focused tab (Undo is offered, not a
 * confirmation: a closed tab is cheap to bring back). Each tab says its tier and its last run.
 *
 * The × on each tab is a pointer affordance only (`aria-hidden`, out of the Tab order): a
 * tablist may own nothing but tabs (axe `aria-required-children`), and the APG's way to close a
 * tab from the keyboard is Delete on the tab itself — announced through `aria-keyshortcuts` —
 * with the ⋯ menu's "Close tab" as the second door.
 */

function runLabel(tab: WorksheetTab): string {
  const r = tab.lastRun;
  if (!r) return 'not run yet';
  const rows = `${formatCount(r.rowCount)}${r.hasMore ? '+' : ''} row${r.rowCount === 1 && !r.hasMore ? '' : 's'}`;
  return `ran ${formatRelative(r.ranAt)} · ${rows}${r.schemaVersion !== null ? ` · schema v${r.schemaVersion}` : ''}`;
}

export function WorksheetTabStrip(props: {
  tabs: WorksheetTab[];
  activeId: string;
  /** Tabs with a query in flight. */
  running: Set<string>;
  onSelect: (id: string) => void;
  onClose: (id: string) => void;
  onNew: () => void;
  /** The id of the panel the tabs control (the editor and result area). */
  panelId: string;
  /**
   * Another member's saved worksheet: its tabs cannot be closed here, and + starts a worksheet of
   * the user's own (the reducer's rule; the button says so).
   */
  readOnly?: boolean;
}) {
  const refs = useRef(new Map<string, HTMLButtonElement>());
  const newButton = useRef<HTMLButtonElement>(null);

  /**
   * Delete on a focused tab closes it and keeps the keyboard where it was (APG tabs): focus moves to
   * the next tab, else the previous one, else — the last tab closed — the "new tab" button. Left
   * alone it fell to <body>, and the next Tab started again from the top of the page.
   */
  function closeFocused(i: number, id: string) {
    const neighbour = props.tabs[i + 1] ?? props.tabs[i - 1];
    props.onClose(id);
    if (neighbour) {
      props.onSelect(neighbour.id);
      refs.current.get(neighbour.id)?.focus();
    } else {
      newButton.current?.focus();
    }
  }

  function onKey(e: React.KeyboardEvent, i: number, id: string) {
    if (e.key === 'Delete') {
      if (!props.readOnly) { e.preventDefault(); closeFocused(i, id); }
      return;
    }
    const to = rovingTabIndex(e.key, i, props.tabs.length);
    if (to === null) return;
    e.preventDefault();
    const tab = props.tabs[to];
    props.onSelect(tab.id);
    refs.current.get(tab.id)?.focus();
  }

  return (
    <div className="wb-tabs">
      <div role="tablist" aria-label="Worksheet tabs" className="wb-tablist">
        {props.tabs.map((t, i) => {
          const active = t.id === props.activeId;
          return (
            <div key={t.id} className={`wb-tab${active ? ' is-on' : ''}`} data-testid="wb-tab" data-tab-id={t.id}>
              <button
                ref={(el) => { if (el) refs.current.set(t.id, el); else refs.current.delete(t.id); }}
                type="button"
                role="tab"
                id={`wb-tab-${t.id}`}
                aria-selected={active}
                aria-controls={props.panelId}
                tabIndex={active ? 0 : -1}
                aria-keyshortcuts={props.readOnly ? undefined : 'Delete'}
                className="wb-tab-main"
                title={`${t.title} — ${t.lang.toUpperCase()}, ${runLabel(t)}`}
                onClick={() => props.onSelect(t.id)}
                onKeyDown={(e) => onKey(e, i, t.id)}
              >
                <span className={`wb-tab-lang is-${t.lang}`}>{t.lang.toUpperCase()}</span>
                <span className="wb-tab-title">{t.title}</span>
                {props.running.has(t.id) && <span className="spin wb-tab-spin" role="img" aria-label="running" />}
                {t.origin === 'builder' && !t.touched && <span className="wb-tab-badge" title="Written by the builder; your first keystroke makes it yours">builder</span>}
              </button>
              {!props.readOnly && (
                <button type="button" className="wb-tab-close" aria-hidden="true" tabIndex={-1}
                  data-testid="wb-tab-close" title={`Close ${t.title} (Delete)`}
                  onClick={() => props.onClose(t.id)}>×</button>
              )}
            </div>
          );
        })}
      </div>
      <button ref={newButton} type="button" className="wb-tab-new" data-testid="wb-tab-new" onClick={props.onNew}
        disabled={props.tabs.length >= MAX_TABS}
        aria-label={props.readOnly ? 'New tab in a worksheet of your own' : 'New tab'}
        title={props.tabs.length >= MAX_TABS ? `A worksheet holds at most ${MAX_TABS} tabs`
          : props.readOnly ? 'New tab — starts a worksheet of your own; this one is read-only' : 'New tab'}>+</button>
    </div>
  );
}
