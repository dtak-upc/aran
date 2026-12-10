import { useEffect, useRef, type ReactNode } from 'react';
import { LEFT_MAX, LEFT_MIN, clampLeft } from '@/lib/workbenchLayout';
import { trapTab } from '../ui/focusTrap';
import { WbSplitter } from './WbSplitter';
import { TabList } from '../ui/Tabs';
import { tabDomId } from '../ui/tabIds';

/**
 * The worksheet's left panel (audit §4.3 S1): Schema | Worksheets | History, dragged between 220
 * and 480 px, collapsed to a 40 px rail (Ctrl/⌘+B, handled by the shell), and — below 1024 px — an
 * overlay drawer that Escape or a click beside it closes.
 *
 * The drawer is modal — a backdrop covers the worksheet — and keeps the modal contract `Dialog`
 * keeps (one shared trap, `ui/focusTrap`): opening it moves focus to the active panel tab, Tab
 * stays inside, and closing it any way (Escape, the backdrop, Ctrl/⌘+B, «, picking a worksheet)
 * puts focus back where it was — the rail button that opened it, or the editor Ctrl/⌘+B was
 * pressed in. It cannot BE a `Dialog`: the panes must stay mounted while it is closed.
 *
 * All three panes stay MOUNTED, the inactive ones `hidden`: the e2e page object reads the schema
 * list's `catalog-class-*` attributes with `evaluateAll` (`WorkbenchPage.catalogClassNames`),
 * which must find them whichever tab is showing — and a filter typed into the list survives a look
 * at History.
 */

export type SidePanelTab = 'schema' | 'worksheets' | 'history';

const TABS: Array<{ id: SidePanelTab; label: string; glyph: string }> = [
  { id: 'schema', label: 'Schema', glyph: '▣' },
  { id: 'worksheets', label: 'Worksheets', glyph: '▤' },
  { id: 'history', label: 'History', glyph: '⎗' },
];

/** The side tabs' DOM-id prefix: tabs `wb-side-tab-<id>` (their testids too), panes `wb-side-pane-<id>`. */
const SIDE_TABS_ID = 'wb-side';
const sidePaneId = (id: string) => `wb-side-pane-${id}`;
const STRIP = TABS.map((t) => ({ id: t.id, label: t.label, testId: `wb-side-tab-${t.id}` }));

export function WorkbenchSidePanel(props: {
  tab: SidePanelTab;
  onTab: (tab: SidePanelTab) => void;
  collapsed: boolean;
  onCollapsedChange: (collapsed: boolean) => void;
  width: number;
  onWidthChange: (width: number) => void;
  /** Narrow viewport: expanded means an overlay drawer over the worksheet. */
  overlay: boolean;
  shortcutHint: string;
  panes: Record<SidePanelTab, ReactNode>;
}) {
  const panel = useRef<HTMLDivElement>(null);
  const drawerOpen = props.overlay && !props.collapsed;
  const tabRef = useRef(props.tab);
  useEffect(() => { tabRef.current = props.tab; });

  useEffect(() => {
    if (!drawerOpen) return;
    const opener = document.activeElement;
    panel.current?.querySelector<HTMLButtonElement>(`#wb-side-tab-${tabRef.current}`)?.focus();
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && opener !== document.body) opener.focus();
      else document.querySelector<HTMLButtonElement>(`[data-testid="wb-rail-${tabRef.current}"]`)?.focus();
    };
  }, [drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') props.onCollapsedChange(true);
    }
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawerOpen, props]);

  function openTab(tab: SidePanelTab) {
    props.onTab(tab);
    props.onCollapsedChange(false);
  }

  const rail = (
    <nav className="wb-rail" aria-label="Workbench side panel">
      {TABS.map((t) => (
        <button key={t.id} type="button" className={`wb-rail-btn${!props.collapsed && props.tab === t.id ? ' is-on' : ''}`}
          aria-label={t.label} title={`${t.label} (${props.shortcutHint} shows or hides the panel)`}
          data-testid={`wb-rail-${t.id}`} onClick={() => openTab(t.id)}>
          <span aria-hidden="true">{t.glyph}</span>
        </button>
      ))}
    </nav>
  );

  return (
    <>
      {(props.collapsed || props.overlay) && rail}
      {drawerOpen && <div className="wb-drawer-backdrop" aria-hidden="true" onClick={() => props.onCollapsedChange(true)} />}
      <div
        ref={panel}
        className={`wb-side${props.overlay ? ' is-drawer' : ''}`}
        style={{ width: props.width }}
        hidden={props.collapsed}
        data-testid="wb-side"
        role={props.overlay ? 'dialog' : undefined}
        aria-modal={drawerOpen ? true : undefined}
        aria-label={props.overlay ? 'Schema, worksheets and history' : undefined}
        onKeyDown={drawerOpen ? (e) => trapTab(e, panel.current) : undefined}
      >
        <div className="wb-side-head">
          {/* The one tab strip (components/ui/Tabs), in the workbench's skin (review of C1); each
              pane stays mounted, so each tab controls its own. */}
          <TabList ariaLabel="Side panel" tabs={STRIP} active={props.tab} onSelect={(id) => props.onTab(id as SidePanelTab)}
            idPrefix={SIDE_TABS_ID} className="wb-side-tabs" tabClassName={(on) => `wb-side-tab${on ? ' is-on' : ''}`}
            panelIdOf={sidePaneId} />
          <button type="button" className="wb-side-collapse" aria-label="Hide the side panel"
            title={`Hide the side panel (${props.shortcutHint})`} data-testid="wb-side-collapse"
            onClick={() => props.onCollapsedChange(true)}>«</button>
        </div>
        {TABS.map((t) => (
          <div key={t.id} role="tabpanel" id={sidePaneId(t.id)} aria-labelledby={tabDomId(SIDE_TABS_ID, t.id)}
            className="wb-side-pane" hidden={props.tab !== t.id}>
            {props.panes[t.id]}
          </div>
        ))}
      </div>
      {!props.collapsed && !props.overlay && (
        <WbSplitter orientation="vertical" label="Resize the side panel" className="wb-vsplit" testId="wb-side-resize"
          value={props.width} min={LEFT_MIN} max={LEFT_MAX} onChange={(w) => props.onWidthChange(clampLeft(w))} />
      )}
    </>
  );
}
