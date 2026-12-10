import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  Folder, Database, FileText, Package, Search, Boxes, NotebookPen, Plus, SunMoon, LogOut, type LucideIcon,
} from 'lucide-react';
import { useAuthStore } from '../stores/authStore';
import useProjectsStore from '../stores/projectsStore';
import { api } from '../services/api';
import { useQueryClient } from '@tanstack/react-query';
import { queries } from '../services/queries';
import { matchCommands, paletteCommands } from '../lib/commandPalette';
import { NAV_ICONS } from './navIcons';
import {
  cachedPaletteIndex, matchObjects, paletteTestIds, refreshPaletteIndex,
  type PaletteIndex, type PaletteObject, type PaletteObjectKind,
} from '../lib/paletteSearch';
import { useTheme } from '../lib/theme';
import { Dialog } from './ui/Dialog';

/**
 * The ⌘K / Ctrl+K palette: pages, a few actions, and the objects a member works with — datasets,
 * integrated classes, data products, repositories, projects and saved worksheets — found by name
 * (UI audit J8-F17; Snowsight's universal search, Databricks' workspace search). On the one Dialog
 * (J8-F10): Tab cannot leave it and focus returns to what opened it.
 *
 * The input is a combobox over a listbox (WAI-ARIA APG): focus stays in the input while
 * ArrowUp/ArrowDown move the active option, named through `aria-activedescendant`; Enter goes.
 * Objects are read when it opens (and kept a minute, refreshed in the background); a kind that
 * could not be read is named under the results, so "no matches" is never said of it.
 */

const OBJECT_ICONS: Record<PaletteObjectKind, LucideIcon> = {
  dataset: FileText, class: Boxes, product: Package, repository: Database, project: Folder, worksheet: NotebookPen,
};

interface PaletteAction {
  id: string;
  label: string;
  hint: string;
  keywords: string;
  icon: LucideIcon;
  run: () => void;
}

/** One row of the listbox, whatever it opens. */
interface Entry {
  key: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  testId: string;
  choose: () => void;
}

interface Section {
  heading: string;
  entries: Entry[];
  /** An object kind's: which, and how many matched when more than `entries` (review 2 of C4). */
  kind?: PaletteObjectKind;
  total?: number;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
}

export const CommandPalette: React.FC<CommandPaletteProps> = ({ open, onClose }) => {
  if (!open) return null;
  // Mounted per open, so the query and cursor start empty every time — a palette remembering the
  // last search reads as broken.
  return <PaletteBody onClose={onClose} />;
};

const PaletteBody: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const navigate = useNavigate();
  const isOwner = useAuthStore((s) => s.activeTenant?.role === 'OWNER');
  const logout = useAuthStore((s) => s.logout);
  const loadProjects = useProjectsStore((s) => s.load);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);
  const queryClient = useQueryClient();
  const isDark = useTheme((s) => s.mode === 'dark');
  const setTheme = useTheme((s) => s.setTheme);
  const themeExplicit = useTheme((s) => s.explicit);
  const setThemePreference = useTheme((s) => s.setPreference);
  const [query, setQuery] = useState('');
  const [cursor, setCursor] = useState(0);
  const [index, setIndex] = useState<PaletteIndex | null>(() => cachedPaletteIndex()?.index ?? null);
  const [loading, setLoading] = useState(index === null);
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const optionId = (i: number) => `${listId}-opt-${i}`;

  useEffect(() => {
    if (cachedPaletteIndex()?.fresh) return;
    let live = true;
    // The projects store's list, loaded first when this page has not loaded it (C1, C5): the
    // store reads it through the query cache, and stays the one copy the views read — the
    // project a picked product activates included. Asked twice at once, it is one request.
    const projects = async () => {
      if (useProjectsStore.getState().status !== 'ready') {
        const loaded = await loadProjects();
        if (!loaded.ok) throw loaded.error ?? new Error('Failed to load projects');
      }
      return useProjectsStore.getState().projects;
    };
    void refreshPaletteIndex({
      projects,
      // The lists' own cached reads (C7): a palette opened over Datasets costs no second request.
      repositories: () => queryClient.fetchQuery(queries.repositories()),
      datasets: () => queryClient.fetchQuery(queries.datasets()),
      listProducts: (projectId) => api.listProducts(projectId),
      listWorksheets: (projectId) => api.listWorksheets(projectId),
      // Integrated classes are a project's: the active project's are searched, and with none
      // chosen the palette says the classes went unsearched rather than showing none.
      // The active project is known once the list is: loading it chooses the only project of
      // someone in one.
      catalog: async () => {
        await projects().catch(() => undefined);
        const projectId = useProjectsStore.getState().activeProjectId;
        return projectId ? queryClient.fetchQuery(queries.queryCatalog(projectId)) : null;
      },
    }).then((next) => {
      if (!live) return;
      setIndex(next);
      setLoading(false);
    });
    return () => { live = false; };
  }, [queryClient, loadProjects]);

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  const actions = useMemo<PaletteAction[]>(() => [
    {
      id: 'create-project', label: 'Create project', hint: 'action', keywords: 'new project add', icon: Plus,
      run: () => { onClose(); navigate('/projects', { state: { create: true } }); },
    },
    // Promotion happens on the Compile · Promote stage; "promote" otherwise found only the Versions history.
    {
      id: 'compile-promote', label: 'Compile · Promote', hint: 'alignments', keywords: 'promote publish compile rebuild schema version',
      icon: NAV_ICONS.layers, run: () => { onClose(); navigate('/alignments?stage=compile'); },
    },
    {
      id: 'theme', label: isDark ? 'Switch to the light theme' : 'Switch to the dark theme', hint: 'action',
      keywords: 'theme dark light mode appearance', icon: SunMoon,
      run: () => { setTheme(isDark ? 'light' : 'dark'); onClose(); },
    },
    // The way back to the OS's theme after a switch (C4 review) — offered only while there is a choice to forget.
    ...(themeExplicit ? [{
      id: 'theme-system', label: 'Follow the system theme', hint: 'action',
      keywords: 'theme system os automatic dark light mode appearance', icon: SunMoon,
      run: () => { setThemePreference('system'); onClose(); },
    }] : []),
    { id: 'sign-out', label: 'Sign out', hint: 'action', keywords: 'logout log out sign out', icon: LogOut, run: () => { onClose(); logout(); } },
  ], [isDark, themeExplicit, setTheme, setThemePreference, onClose, navigate, logout]);

  const testIds = useMemo(() => paletteTestIds(index?.objects ?? []), [index]);
  const sections = useMemo<Section[]>(() => {
    const q = query.trim().toLowerCase();
    const pages = matchCommands(paletteCommands(isOwner), query).map<Entry>((c) => ({
      key: `page:${c.to}`, label: c.label, hint: c.hint, icon: NAV_ICONS[c.icon],
      testId: `palette-page-${c.to.replace(/^\//, '')}`, choose: () => go(c.to),
    }));
    const acts = actions
      .filter((a) => !q || `${a.label} ${a.keywords}`.toLowerCase().includes(q))
      .map<Entry>((a) => ({ key: `action:${a.id}`, label: a.label, hint: a.hint, icon: a.icon, testId: `palette-action-${a.id}`, choose: a.run }));
    const objectEntry = (o: PaletteObject): Entry => ({
      key: `${o.kind}:${o.id}`, label: o.name, hint: o.detail, icon: OBJECT_ICONS[o.kind],
      testId: testIds.get(`${o.kind}:${o.id}`) ?? `palette-${o.kind}-${o.identifier ?? o.name}`,
      choose: () => {
        if (o.activateProject) setActiveProject(o.activateProject);
        go(o.to);
      },
    });
    const objects = matchObjects(index?.objects ?? [], query).map<Section>((g) => ({
      heading: g.heading, entries: g.items.map(objectEntry), kind: g.kind, total: g.total,
    }));
    return [
      ...(pages.length > 0 ? [{ heading: 'Pages', entries: pages }] : []),
      ...objects,
      ...(acts.length > 0 ? [{ heading: 'Actions', entries: acts }] : []),
    ];
    // `go` closes over the stable navigate and onClose.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query, isOwner, index, testIds, actions, setActiveProject]);

  const flat = useMemo(() => sections.flatMap((s) => s.entries), [sections]);
  const at = Math.min(cursor, Math.max(flat.length - 1, 0));

  // Keep the active option in view as the arrows move it.
  useEffect(() => {
    document.getElementById(optionId(at))?.scrollIntoView?.({ block: 'nearest' });
    // optionId is derived from a stable id.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [at]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setCursor(Math.min(at + 1, flat.length - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setCursor(Math.max(at - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      flat[at]?.choose();
    }
  };

  const unsearched = index?.unsearched ?? [];
  const typed = query.trim() !== '';
  const objectSections = sections.filter((s) => s.kind !== undefined);
  const objectCount = objectSections.reduce((n, s) => n + s.entries.length, 0);
  const objectTotal = objectSections.reduce((n, s) => n + (s.total ?? s.entries.length), 0);
  let n = -1;

  return (
    <Dialog
      open
      onClose={onClose}
      label="Command palette"
      testId="command-palette"
      align="top"
      maxWidth="max-w-xl"
      initialFocusRef={inputRef}
      className="glass"
    >
      <div className="flex items-center gap-2.5 px-4 h-11 border-b border-border">
        <Search size={14} className="text-muted-foreground shrink-0" aria-hidden="true" />
        <input
          ref={inputRef}
          value={query}
          onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
          onKeyDown={onKeyDown}
          placeholder="Search datasets, classes, products… or go to a page"
          aria-label="Search Aran"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={flat.length > 0 ? optionId(at) : undefined}
          autoComplete="off"
          data-testid="command-palette-input"
          className="flex-1 bg-transparent outline-none font-mono text-[13px] text-foreground placeholder:text-muted-foreground"
        />
        <kbd className="font-mono text-[10.5px] text-muted-foreground border border-border rounded px-1.5 py-0.5">esc</kbd>
      </div>
      <div id={listId} role="listbox" aria-label="Results" className="max-h-80 overflow-y-auto py-1.5">
        {sections.map((section) => {
          const headingId = `${listId}-${section.heading.replace(/\W+/g, '-')}`;
          return (
            <div key={section.heading} role="group" aria-labelledby={headingId}>
              <div id={headingId} role="presentation"
                className="px-4 pt-2 pb-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground">
                {section.heading}
              </div>
              {section.entries.map((entry) => {
                n += 1;
                const i = n;
                const Icon = entry.icon;
                return (
                  // The keyboard reaches options through the combobox (aria-activedescendant),
                  // never by focusing them, so an option needs only the pointer's click.
                  // eslint-disable-next-line jsx-a11y/click-events-have-key-events
                  <div
                    key={entry.key}
                    id={optionId(i)}
                    role="option"
                    aria-selected={i === at}
                    tabIndex={-1}
                    data-testid={entry.testId}
                    onClick={entry.choose}
                    onMouseEnter={() => setCursor(i)}
                    className={`w-full flex items-center gap-3 px-4 h-9 text-left font-mono text-[12.5px] cursor-pointer transition-colors ${
                      i === at ? 'bg-primary/10 text-primary' : 'text-foreground hover:bg-muted/40'
                    }`}
                  >
                    <Icon size={14} className="shrink-0" aria-hidden="true" />
                    <span className="font-semibold truncate">{entry.label}</span>
                    <span className="ml-auto text-[11px] text-muted-foreground truncate max-w-[50%]">{entry.hint}</span>
                  </div>
                );
              })}
              {section.kind && section.total !== undefined && section.total > section.entries.length && (
                <div role="presentation" data-testid={`palette-${section.kind}-more`}
                  className="px-4 pb-1 font-mono text-[10.5px] text-muted-foreground">
                  {section.entries.length} of {section.total} shown — keep typing to narrow them.
                </div>
              )}
            </div>
          );
        })}
      </div>
      <div className="border-t border-border px-4 py-2 font-mono text-[11px] text-muted-foreground space-y-1">
        {/* What the search covered, said as it changes — never "no matches" about what was not read. */}
        <p role="status" data-testid="command-palette-status">
          {loading
            ? 'Searching your datasets, classes, products, repositories and worksheets…'
            : typed && flat.length === 0
              ? unsearched.length > 0 ? 'No matches in what could be searched.' : 'No matches.'
              : typed
                ? objectTotal > objectCount
                  ? `${objectTotal} objects found by name; ${objectCount} shown — keep typing to narrow them.`
                  : `${objectCount} object${objectCount === 1 ? '' : 's'} found by name.`
                : 'Type to search datasets, classes, products, repositories, projects and worksheets.'}
        </p>
        {!loading && unsearched.length > 0 && (
          <p role="note" data-testid="command-palette-unsearched" className="text-warning">
            Not searched: {unsearched.join('; ')}.
          </p>
        )}
      </div>
    </Dialog>
  );
};
