import React from 'react';
import { Link } from 'react-router-dom';
import { X } from 'lucide-react';
import { TabList, TabPanel, type TabItem } from '@/components/ui/Tabs';

/**
 * One object page (UI Tier C1, audit J8-P6): every object — a dataset, a repository, an integrated
 * class, a data product — opens on the same anatomy, so "what is this, is it healthy, what can I do
 * with it, what uses it, what changed" is answered in the same place everywhere (Databricks Catalog
 * Explorer's table page; Snowsight's object pages). A version comparison is not one of them: it is
 * a linkable section of the versions page (`?compare=`), with no tabs of its own.
 *
 * - **Header**: the kind, the object's name, its status, and its actions — the delete and refresh
 *   a page used to lack (J2-F14) live here, not three tabs deep.
 * - **Routed tabs**, in the anatomy's order: Overview, Schema, Preview, Used by, Access, History
 *   (`lib/objectAnatomy.ts`). An object shows only the tabs it has something true to say in — a
 *   tab that could only ever say "nothing here" is left out rather than shown empty. An object's
 *   own sections (a dataset's Profile, Constraints and Wrapper) sit between them where they
 *   belong. The open tab is in the address (`?tab=`), so a reload or a link opens it again.
 * - A notice slot under the header carries what is happening to the object right now — a job's
 *   card, a failure — so it is seen on every tab.
 */
export interface ObjectTab extends TabItem {
  render: () => React.ReactNode;
}

export interface ObjectPageBack {
  label: string;
  /** A link back (the list, as it was filtered); else `onClick`. */
  to?: string;
  /** Router state the link carries — e.g. which row the list should focus on return. */
  state?: unknown;
  onClick?: () => void;
}

export interface ObjectPageProps {
  /** What the object is, in words: "Dataset", "Integrated class". */
  kind: string;
  name: React.ReactNode;
  nameTestId?: string;
  icon?: React.ReactNode;
  back: ObjectPageBack;
  /** A line under the name: where the object lives (its repository, its project). */
  subtitle?: React.ReactNode;
  /** Badges: its status, how it is read. */
  status?: React.ReactNode;
  /** Buttons for what can be done to the object, in the header. */
  actions?: React.ReactNode;
  onClose?: () => void;
  closeTestId?: string;
  /** What happens to the object right now (a job's card), above the tabs. */
  notice?: React.ReactNode;
  tabs: readonly ObjectTab[];
  activeTab: string;
  onSelectTab: (id: string) => void;
  /** Unique on the page: the tabs' and panel's DOM ids derive from it. */
  idPrefix: string;
  testId?: string;
}

export const ObjectPage: React.FC<ObjectPageProps> = ({
  kind, name, nameTestId, icon, back, subtitle, status, actions, onClose, closeTestId, notice,
  tabs, activeTab, onSelectTab, idPrefix, testId,
}) => {
  const current = tabs.find((t) => t.id === activeTab) ?? tabs[0];
  const backClass = 'text-muted-foreground hover:text-foreground transition-colors text-[12px] font-mono focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary rounded-sm';
  return (
    <article
      data-testid={testId}
      aria-labelledby={`${idPrefix}-name`}
      className="w-full rounded border border-border bg-card shadow-2xl overflow-hidden flex flex-col flex-grow min-h-0 text-foreground font-mono"
    >
      <header className="flex flex-wrap items-start gap-x-4 gap-y-2 border-b border-border bg-muted/20 px-5 py-3 shrink-0">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-[11px]">
            {back.to ? (
              <Link to={back.to} state={back.state} className={backClass}>← {back.label}</Link>
            ) : (
              <button type="button" onClick={back.onClick} className={backClass}>← {back.label}</button>
            )}
            <span className="text-muted-foreground opacity-40" aria-hidden="true">/</span>
            <span className="uppercase tracking-wider text-[10px] text-muted-foreground">{kind}</span>
          </div>
          <h2 id={`${idPrefix}-name`} className="mt-1 flex items-center gap-2 text-[15px] text-primary font-semibold min-w-0">
            {icon}
            <span className="font-mono truncate" data-testid={nameTestId}>{name}</span>
          </h2>
          {subtitle && <div className="mt-1 text-[11px] text-muted-foreground">{subtitle}</div>}
          {status && <div className="mt-2 flex flex-wrap items-center gap-2">{status}</div>}
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {actions}
          {onClose && (
            <button
              type="button"
              data-testid={closeTestId}
              onClick={onClose}
              aria-label={`Close ${kind.toLowerCase()}`}
              className="ml-1 text-muted-foreground hover:text-foreground transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary rounded-sm"
            >
              <X size={16} aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {notice}

      <TabList
        ariaLabel={`${kind} sections`}
        tabs={tabs}
        active={current?.id ?? ''}
        onSelect={onSelectTab}
        idPrefix={idPrefix}
      />

      {current && (
        <TabPanel
          idPrefix={idPrefix}
          active={current.id}
          className="flex-1 overflow-y-auto p-6 bg-card flex flex-col min-h-0"
        >
          {current.render()}
        </TabPanel>
      )}
    </article>
  );
};

/** A labelled fact in an Overview: term and value, the page's one key/value layout. */
export const Fact: React.FC<{ label: React.ReactNode; children: React.ReactNode; testId?: string }> = ({ label, children, testId }) => (
  <>
    <dt className="text-[10px] uppercase tracking-wider text-muted-foreground pt-[2px]">{label}</dt>
    <dd className="text-[12px] text-foreground min-w-0 break-words" data-testid={testId}>{children}</dd>
  </>
);

export const Facts: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <dl className={`grid grid-cols-[minmax(7rem,auto)_minmax(0,1fr)] gap-x-4 gap-y-2 ${className ?? ''}`}>{children}</dl>
);

/** A section heading inside a tab. */
export const SectionTitle: React.FC<{ children: React.ReactNode; right?: React.ReactNode }> = ({ children, right }) => (
  <div className="flex items-baseline justify-between gap-3 mb-2">
    <h3 className="text-[10px] uppercase tracking-wider text-muted-foreground font-semibold">{children}</h3>
    {right && <div className="text-[10px] text-muted-foreground">{right}</div>}
  </div>
);
