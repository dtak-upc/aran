import React, { useRef } from 'react';
import { panelDomId, tabDomId } from './tabIds';
import { rovingTabIndex } from './rovingTabs';

/**
 * The one tab strip (WAI-ARIA APG tabs, automatic activation) — the object pages' sections and
 * the workbench's result and side-panel tabs alike (UI Tier C1 and its review). Before it, every
 * tabbed screen hand-rolled its own row of buttons, and the dataset page's were plain buttons: no
 * `tablist`, no selected state a screen reader could hear, and no arrow keys; the workbench's two
 * strips each carried a copy of the key handling.
 *
 * - One tab is in the Tab order (roving `tabIndex`); ArrowLeft/ArrowRight move and wrap, Home and
 *   End jump to the ends, and moving selects — a tab that loads says so in its panel, it never
 *   holds the selection back.
 * - Each tab names the panel it controls; {@link TabPanel} is labelled by the selected tab.
 * - The selection is the caller's: an object page keeps it in the address (`?tab=`), so a reload
 *   or a link opens the same tab (Catalog Explorer, BigQuery console).
 */
export interface TabItem {
  id: string;
  label: React.ReactNode;
  /** A contract for the e2e page objects (`dataset-tab-preview`, …). */
  testId?: string;
  /** A short count or marker after the label, e.g. how many products use the object. */
  badge?: React.ReactNode;
}


interface TabListProps {
  /** Names the strip for a screen reader: "Dataset sections". */
  ariaLabel: string;
  tabs: readonly TabItem[];
  active: string;
  onSelect: (id: string) => void;
  /** Prefix for the tabs' and the panel's DOM ids — unique on the page. */
  idPrefix: string;
  className?: string;
  /** A tab's classes, for a strip with its own skin (the workbench's). Default: the object pages'. */
  tabClassName?: (selected: boolean) => string;
  /** The panel each tab controls, when each has its own (the workbench side panel keeps every pane
   *  mounted and hides the others). Default: the one panel, {@link panelDomId}. */
  panelIdOf?: (id: string) => string;
}

const defaultTabClass = (selected: boolean) =>
  `px-5 py-3 text-xs font-semibold uppercase tracking-wider border-r border-border transition-all whitespace-nowrap focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary ${
    selected
      ? 'bg-card text-primary border-b-2 border-b-primary -mb-[1px]'
      : 'text-muted-foreground hover:text-foreground'
  }`;

export const TabList: React.FC<TabListProps> = ({
  ariaLabel, tabs, active, onSelect, idPrefix, className, tabClassName = defaultTabClass, panelIdOf,
}) => {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  // A selection that names no tab (a stale `?tab=`) leaves the first one reachable by Tab.
  const focusable = tabs.some((t) => t.id === active) ? active : tabs[0]?.id;

  const onKeyDown = (e: React.KeyboardEvent, index: number) => {
    const i = rovingTabIndex(e.key, index, tabs.length);
    if (i === null) return;
    e.preventDefault();
    onSelect(tabs[i].id);
    refs.current[i]?.focus();
  };

  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      aria-orientation="horizontal"
      className={className ?? 'flex border-b border-border bg-muted/10 shrink-0 overflow-x-auto'}
    >
      {tabs.map((t, i) => {
        const selected = t.id === active;
        return (
          <button
            key={t.id}
            ref={(el) => { refs.current[i] = el; }}
            type="button"
            role="tab"
            id={tabDomId(idPrefix, t.id)}
            aria-selected={selected}
            aria-controls={panelIdOf ? panelIdOf(t.id) : panelDomId(idPrefix)}
            tabIndex={t.id === focusable ? 0 : -1}
            data-testid={t.testId}
            // The badge's margin is not a space, so the accessible name ran "Used by2".
            aria-label={typeof t.label === 'string' && (typeof t.badge === 'string' || typeof t.badge === 'number')
              ? `${t.label} (${t.badge})` : undefined}
            onClick={() => onSelect(t.id)}
            onKeyDown={(e) => onKeyDown(e, i)}
            className={tabClassName(selected)}
          >
            {t.label}
            {t.badge !== undefined && t.badge !== null && (
              <span className="ml-1.5 font-mono text-[10px] font-normal normal-case tracking-normal text-muted-foreground">
                {t.badge}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
};

interface TabPanelProps {
  idPrefix: string;
  active: string;
  className?: string;
  testId?: string;
  children: React.ReactNode;
}

/**
 * Where a keyboard user's focus is, on a panel: the strip's own ring, drawn inside the panel so a
 * scrolling body does not clip it. A Tab stop with no indicator fails WCAG 2.4.7 (review of C1),
 * so it is the panel's, not left to each caller's classes.
 */
const PANEL_FOCUS_RING = 'focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary';

/** The selected tab's panel: labelled by its tab, and focusable so Tab from the strip lands in it. */
export const TabPanel: React.FC<TabPanelProps> = ({ idPrefix, active, className, testId, children }) => (
  <div
    role="tabpanel"
    id={panelDomId(idPrefix)}
    aria-labelledby={tabDomId(idPrefix, active)}
    tabIndex={0}
    data-testid={testId}
    className={`${className ?? ''} ${PANEL_FOCUS_RING}`.trim()}
  >
    {children}
  </div>
);
