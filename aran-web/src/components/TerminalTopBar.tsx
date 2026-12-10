import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { RefreshCw, Search, ListChecks, Menu as MenuIcon } from 'lucide-react';
import { StatusDot } from './StatusDot';
import { CommandPalette } from './CommandPalette';
import { JobsDrawer } from './JobsDrawer';
import { useProjectsStore } from '../stores/projectsStore';
import { useJobsStore } from '../stores/jobsStore';
import { useJobsPolling } from '../hooks/useJobEvents';
import { isLive, unseenFailures } from '../lib/jobs';
import { probeBackendHealth, probeIdentity } from '../lib/backendHealth';
import { INITIAL_SYSTEMS, overallHealth, systemsFromProbes, type SystemRow } from '../lib/diagnostics';
import { DiagnosticsList } from './DiagnosticsList';
import { shortcutLabel } from '../lib/commandPalette';
import { SimulationBadge } from './SimulationBadge';
import { ProjectSwitcher } from './ProjectSwitcher';
import { Popover } from './ui/Popover';
import { LAYER } from './ui/layers';
import { crumbsFor } from '../lib/routes';
import { projectShownName } from '@/lib/projectAccess';
import { useNavigationStore } from '../stores/navigationStore';
import { useShellMode } from '../lib/layout';
import { formatAsOf } from '@/lib/format';
import { readStored, writeStored } from '@/lib/browserStorage';

/** When the jobs drawer was last opened, so the button flags only failures that are news. */
const JOBS_SEEN_KEY = 'aran.ui.jobsSeenAt';

function storedJobsSeenAt(): number {
  return Number(readStored(JOBS_SEEN_KEY)) || 0;
}

/**
 * The top bar's way into the jobs drawer (UI audit J8-F7), on every page: how many jobs are
 * running, and whether any failed since the drawer was last opened.
 */
const JobsButton: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [seenAt, setSeenAt] = useState<number>(storedJobsSeenAt);
  useJobsPolling(open);
  const jobs = useJobsStore((s) => s.jobs);
  const running = useMemo(() => Object.values(jobs).filter(isLive).length, [jobs]);
  const newFailures = useMemo(() => unseenFailures(Object.values(jobs), seenAt), [jobs, seenAt]);

  const openDrawer = () => {
    const at = Date.now();
    // Storage can be unavailable (private mode); the in-memory value still works.
    writeStored(JOBS_SEEN_KEY, String(at));
    setSeenAt(at);
    setOpen(true);
  };

  return (
    <>
      <JobsButtonView running={running} newFailures={newFailures} onOpen={openDrawer} />
      <JobsDrawer open={open} onClose={() => setOpen(false)} />
    </>
  );
};

interface JobsButtonViewProps {
  running: number;
  newFailures: number;
  onOpen: () => void;
}

/** The jobs button for one count of running and unseen failed jobs — no store, no clock. */
export const JobsButtonView: React.FC<JobsButtonViewProps> = ({ running, newFailures, onOpen }) => {
  const summary = [
    running > 0 ? `${running} running` : null,
    newFailures > 0 ? `${newFailures} failed since you last looked` : null,
  ].filter(Boolean).join(', ');

  return (
    <button
      type="button"
      data-testid="topbar-jobs-button"
      onClick={onOpen}
      aria-label={summary ? `Jobs — ${summary}` : 'Jobs'}
      title={summary ? `Jobs — ${summary}` : 'Jobs: running, failed and recent'}
      className="relative inline-flex items-center gap-1.5 text-[12px] px-2.5 py-1.5 rounded border border-border text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors"
    >
      <ListChecks className="w-3.5 h-3.5" aria-hidden="true" />
      {/* Below 640 px the word makes way for the other controls; the button keeps its name. */}
      <span className="max-sm:sr-only">Jobs</span>
      {running > 0 && (
        // Solid primary, not a tint: the count must read at AA contrast in both skins.
        <span data-testid="topbar-jobs-running"
          className="min-w-[18px] h-[18px] px-1 rounded-full bg-primary text-primary-foreground text-[10px] font-mono font-semibold tabular-nums flex items-center justify-center">
          {running}
        </span>
      )}
      {newFailures > 0 && (
        <span data-testid="topbar-jobs-failed" aria-hidden="true"
          className="absolute -top-1 -right-1 w-2.5 h-2.5 rounded-full bg-error ring-2 ring-card" />
      )}
    </button>
  );
};


export const TerminalTopBar: React.FC = () => {
  const location = useLocation();
  const mode = useShellMode();
  const navDrawerOpen = useNavigationStore((s) => s.navDrawerOpen);
  const setNavDrawerOpen = useNavigationStore((s) => s.setNavDrawerOpen);
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [isChecking, setIsChecking] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const shortcut = useMemo(() => shortcutLabel(globalThis.navigator?.platform), []);
  // Rows start "unknown" (checking): the popover once defaulted every service to operational.
  const [systems, setSystems] = useState<SystemRow[]>(INITIAL_SYSTEMS);
  const [lastChecked, setLastChecked] = useState<Date | null>(null);

  // Real breadcrumbs: the route, plus the REAL active project from the shared store
  // (never the hardcoded fictional demo project the old bar showed on every page —
  // redesign brief, chrome HIGH #1 + cross-cutting "Global project context").
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const projects = useProjectsStore((s) => s.projects);
  const loadProjects = useProjectsStore((s) => s.load);
  // The crumb can only name the active project if the store holds the project list —
  // and not every page loads it (AlignmentsView fetches projects with its own state).
  // Found by ui1-soft-ui.spec: a direct /alignments load showed no project crumb.
  useEffect(() => {
    if (activeProjectId && projects.length === 0) void loadProjects();
    // Deliberately keyed on activeProjectId only: projects.length would re-fire on
    // a legitimately empty tenant, and loadProjects is a stable zustand action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeProjectId]);
  // From the route table (J8-F16): page names, never slugs or ids; the object a page has open by
  // name; the project only on the pages it scopes; every crumb but the last a link.
  const objectName = useNavigationStore((s) => s.objectName);
  const crumbs = useMemo(() => {
    const active = projects.find((p) => p.id === activeProjectId) ?? null;
    // With the handle when another project has the name: on the schema pages the crumb is what
    // says which project a promote or a rollback reaches.
    const project = active && { id: active.id, name: projectShownName(active, projects) };
    return crumbsFor(location.pathname, { project, objectName });
  }, [location.pathname, projects, activeProjectId, objectName]);

  // Aborted when the bar unmounts. A check still in flight would otherwise go on to ask Keycloak
  // and set state on a bar that is gone — and in a DOM test, send a request the next test is
  // charged with.
  const healthAbort = useRef<AbortController | null>(null);

  const checkHealth = async () => {
    if (isChecking) return;
    const signal = healthAbort.current?.signal;
    setIsChecking(true);

    const { api: apiStatus, db: dbStatus } = await probeBackendHealth(signal);
    if (signal?.aborted) return;

    const keycloakStatus = await probeIdentity(signal);
    if (signal?.aborted) return;

    // The gateway is derived inside systemsFromProbes, from the probes that travel through it.
    setSystems(systemsFromProbes({ api: apiStatus, iam: keycloakStatus, db: dbStatus }));
    setLastChecked(new Date());

    setIsChecking(false);
  };

  useEffect(() => {
    // checkHealth is intentionally not memoized/depended-on: this runs once on mount
    // and owns its own 30s interval — re-running it on every render (or every time an
    // unmemoized checkHealth identity "changes") would tear the interval down constantly.
    // Its own re-entrancy guard (`if (isChecking) return`) is what setIsChecking(true)
    // synchronously flips, which is the setState this effect body reaches into.
    const controller = new AbortController();
    healthAbort.current = controller;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void checkHealth();
    const intervalId = setInterval(() => {
      void checkHealth();
    }, 30000);
    return () => {
      clearInterval(intervalId);
      controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // ⌘K / Ctrl+K opens the palette from anywhere in the shell.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPaletteOpen((o) => !o);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const overall = useMemo(() => overallHealth(systems), [systems]);
  const overallStatusLabel = overall.label;

  const overallStatusDotVariant = {
    checking: 'idle' as const,
    offline: 'err' as const,
    degraded: 'warn' as const,
    online: 'ok' as const,
  }[overall.state];

  const lastCheckedLabel = useMemo(() => {
    if (!lastChecked) return null;
    return formatAsOf(lastChecked, { seconds: true });
  }, [lastChecked]);

  return (
    <header className={`h-12 px-2 sm:px-4 border-b border-border bg-card flex items-center gap-2 sm:gap-3 shrink-0 select-none ${LAYER.chrome}`}>
      {/* Below 768 px there is no rail (D1): this opens the navigation as a sheet, where the
          sheet's own close, Escape and a followed link put focus back or on the new page. */}
      {mode === 'drawer' && (
        <button
          type="button"
          data-testid="topbar-nav-toggle"
          onClick={() => setNavDrawerOpen(true)}
          aria-label="Open navigation"
          aria-haspopup="dialog"
          aria-expanded={navDrawerOpen}
          className="shrink-0 w-9 h-9 inline-flex items-center justify-center rounded-md border border-border text-muted-foreground hover:text-foreground hover:border-primary/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MenuIcon className="w-4 h-4" aria-hidden="true" />
        </button>
      )}
      <ProjectSwitcher />
      <nav aria-label="Breadcrumb" data-testid="topbar-crumbs" className="min-w-0">
        <ol className="flex items-center gap-2 min-w-0">
          {crumbs.map((c, i) => {
            const last = i === crumbs.length - 1;
            return (
              <li key={`${i}-${c.label}`} className="flex items-center gap-2 min-w-0">
                {c.to && !last ? (
                  <Link
                    to={c.to}
                    className="text-[13px] text-muted-foreground hover:text-foreground hover:underline underline-offset-2 truncate rounded-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    {c.label}
                  </Link>
                ) : (
                  <span aria-current={last ? 'page' : undefined}
                    className={`text-[13px] truncate ${last ? 'text-foreground font-semibold' : 'text-muted-foreground'}`}>
                    {c.label}
                  </span>
                )}
                {!last && <span aria-hidden="true" className="text-muted-foreground opacity-40 text-[13px]">/</span>}
              </li>
            );
          })}
        </ol>
      </nav>

      <div className="flex-grow" />

      {/* UI-OD6: demo mode is a simulation, said on every screen, not only where rows appear. */}
      <SimulationBadge />

      <button
        type="button"
        data-testid="topbar-command-button"
        onClick={() => setPaletteOpen(true)}
        className="flex items-center gap-2 text-[12.5px] px-3 py-1.5 bg-muted/40 border border-border rounded-full text-muted-foreground hover:text-foreground hover:border-primary/40 transition-colors cursor-pointer max-sm:px-2.5"
      >
        <Search size={12} className="shrink-0" aria-hidden="true" />
        {/* J8-F17: the palette searches objects by name as well as going to pages (C4), so the pill
            may say "Search" again — A1 had relabelled it "Go to…" while it could not. */}
        <span className="max-sm:sr-only">Search or go to…</span>
        <span className="w-[1px] h-2.5 bg-border max-sm:hidden" />
        <kbd className="text-muted-foreground font-semibold font-sans max-sm:hidden">{shortcut}</kbd>
      </button>

      <JobsButton />

      {/* System diagnostics: the shared Popover (J8-F10) — Escape closes it and focus returns to
          the dot, where the old hand-rolled panel ignored both. */}
      <Popover
        open={showStatusMenu}
        onOpenChange={setShowStatusMenu}
        label="System diagnostics"
        testId="topbar-status-panel"
        align="end"
        className="min-w-[270px] glass rounded-lg border border-border p-4 shadow-2xl"
        trigger={(p) => (
          <button
            type="button"
            {...p}
            data-testid="topbar-status"
            aria-label={`System status: ${overallStatusLabel}`}
            className="inline-flex items-center outline-none cursor-pointer rounded focus-visible:ring-2 focus-visible:ring-ring"
          >
            <StatusDot variant={overallStatusDotVariant} label={overallStatusLabel} labelClassName="max-sm:hidden" />
          </button>
        )}
      >
        <div className="flex justify-between items-center mb-1">
          <div className="flex items-center gap-1.5">
            <StatusDot variant={overallStatusDotVariant} />
            <span className="text-[11px] font-bold uppercase tracking-wider text-foreground">System Diagnostics</span>
          </div>
          <button
            type="button"
            onClick={checkHealth}
            disabled={isChecking}
            aria-label="Probe the services again"
            className="p-1 text-muted-foreground hover:text-primary hover:border-primary/30 border border-border rounded transition-all cursor-pointer disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isChecking ? 'animate-spin' : ''}`} aria-hidden="true" />
          </button>
        </div>
        <div className="text-[11px] text-muted-foreground font-sans leading-normal">
          {lastCheckedLabel
            ? `Probed live — last checked ${lastCheckedLabel}, every 30 s.`
            : 'First probe in flight — nothing reported yet.'}
        </div>

        <span className="block h-[1px] bg-border my-2.5" />

        <DiagnosticsList systems={systems} compact />
      </Popover>

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </header>
  );
};
