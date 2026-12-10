import React, { useEffect, useMemo } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import useProjectsStore, { preferredProjectId } from '@/stores/projectsStore';
import { useJobsStore } from '@/stores/jobsStore';
import { useDashboardSummary } from '@/hooks/queries';
import { attentionRows } from '@/lib/attention';
import { orientation, projectSchemaOf } from '@/lib/orientation';
import { shownFromReadAt } from '@/lib/staleRead';
import { Time } from '@/components/ui/Time';
import { ErrorNotice } from '@/components/ErrorNotice';
import { GettingStarted } from '@/components/GettingStarted';
import { NeedsAttention } from '@/components/NeedsAttention';
import { RecentActivity } from '@/components/activity/RecentActivity';
import { DataTable, Column } from '@/components/DataTable';
import { StatusDot } from '@/components/StatusDot';
import { projectStatus } from '@/lib/projectStatus';
import { projectPath } from '@/lib/objectPaths';
import { projectShownName, projectShownNames } from '@/lib/projectAccess';
import { StatStrip, StatTile } from '@/components/StatStrip';
import { FolderGit, Database, CheckCircle2, Layers } from 'lucide-react';

/**
 * DashboardView — Home.
 *
 * Every tile is a count the backend derived, every "needs attention" row an object or job whose own
 * state says so, and every activity line an audit row it wrote. There are deliberately no
 * sparklines: Aran does not retain a time series for any of these, and a trend line drawn from
 * nothing is a lie about what the system knows.
 *
 * Top to bottom, what a returning person asks (UI audit J1-P9): did anything break (Needs
 * attention, linked to its fix), where am I in setting this up (the checklist, until a schema is
 * promoted), which projects are mine, and what has happened lately (Recent activity, a window onto
 * the Activity page).
 */
export const DashboardView: React.FC = () => {
  const navigate = useNavigate();
  // Selected field by field: `load()` fires several separate `set()` calls, and a
  // whole-store subscription re-renders this whole view on each one.
  const projects = useProjectsStore((s) => s.projects);
  const projectsStatus = useProjectsStore((s) => s.status);
  const projectsError = useProjectsStore((s) => s.loadError);
  const load = useProjectsStore((s) => s.load);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);

  // The summary is server state in the query cache (UI Tier C7): a return to the dashboard paints
  // the last counts while it re-reads them, and a write or job that moves a count re-reads it
  // (lib/cacheInvalidation.ts). A failure is shown while nothing is re-reading — a Retry in
  // flight takes the notice down, so the retry is seen to happen.
  const summaryQuery = useDashboardSummary();
  const summary = summaryQuery.data ?? null;
  const summaryError = summaryQuery.isFetching ? null : summaryQuery.error;
  // A re-read that failed keeps the last counts on screen (the cache does): the notice then says
  // they are the last answer and when it was read, not that the summary could not be loaded
  // over tiles that show it (review of C7).
  const summaryStale = summaryError != null && summary !== null;
  const loadSummary = () => void summaryQuery.refetch();

  // What waits on a person: the server's items, plus the jobs this tab knows failed (the top bar keeps
  // that list fresh on every page). A failed dataset or product the server lists is that row, once.
  const jobs = useJobsStore((s) => s.jobs);
  const jobsState = useJobsStore((s) => s.loadState);
  const jobsError = useJobsStore((s) => s.loadError);
  const dismissedJobs = useJobsStore((s) => s.dismissed);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);

  useEffect(() => {
    void load();
    // `load` is a zustand action — stable — so this still runs exactly once on mount.
  }, [load]);

  // Each project numbers its own versions: the schema tile and the checklist read the project the
  // person works in. Until the project list is read, "no project chosen" would be a guess.
  const projectsKnown = projectsStatus === 'ready' || projectsStatus === 'error';
  const schema = summary ? projectSchemaOf(summary, activeProjectId) : null;
  const activeProject = projects.find((p) => p.id === activeProjectId);
  const activeProjectName = activeProject ? projectShownName(activeProject, projects) : null;

  const stats: StatTile[] = useMemo(() => {
    // A tile that could not load says so; it never reads as a zero (J1-F7).
    const failed = !summary && summaryError != null;
    const unchosen = !!summary && summary.projects > 0 && activeProjectId === null;
    const waiting = !!summary && summary.projects > 0 && activeProjectId === null && !projectsKnown;
    const val = (n: number | undefined) => (summary ? String(n ?? 0).padStart(2, '0') : '—');
    const delta = (text: string) => (failed ? "couldn't load" : summary ? text : 'loading');

    return [
      {
        key: 'projects',
        label: 'projects',
        value: val(summary?.projects),
        delta: delta('visible to you'),
        icon: <FolderGit size={14} className="text-primary" />,
      },
      {
        key: 'repositories',
        label: 'repositories',
        value: val(summary?.repositories),
        delta: delta('registered sources'),
        icon: <Database size={14} className="text-muted-foreground" />,
      },
      {
        key: 'datasets',
        label: 'datasets',
        value: val(summary?.datasets),
        delta: delta(summary ? `${summary.readyDatasets} ready` : ''),
        icon: <CheckCircle2 size={14} className="text-success" />,
      },
      {
        key: 'schema',
        label: 'active schema',
        value: !summary || unchosen ? '—' : schema?.activeSchemaVersion != null ? `v${schema.activeSchemaVersion}` : 'none',
        delta: delta(waiting ? 'reading your projects' : unchosen ? 'choose a project'
          : schema?.activeSchemaVersion != null ? `promoted${activeProjectName ? ` in ${activeProjectName}` : ''}`
          : 'nothing promoted yet'),
        icon: <Layers size={14} className="text-warning" />,
      },
    ];
  }, [summary, summaryError, schema, activeProjectId, activeProjectName, projectsKnown]);

  // No progress column (J1-F10): nothing ever wrote the field, so every project read 0 %
  // forever, a promoted one included.
  const projCols: Column[] = [
    { key: 'idx', label: '', srLabel: 'Row', width: '28px', num: true, mono: true },
    { key: 'name', label: 'project', mono: true },
    { key: 'status', label: 'status', width: '110px' },
    { key: 'createdAt', label: 'created', width: '150px', align: 'right', mono: true },
  ];

  const recentProjectsMapped = useMemo(() => {
    return projects.slice(0, 5).map((p, index) => {
      return {
        id: p.id,
        idx: String(index + 1).padStart(2, '0'),
        name: projectShownName(p, projects),
        color: p.color,
        status: projectStatus(p),
        createdAt: p.createdAt ?? null,
      };
    });
  }, [projects]);

  const projectNames = useMemo(() => projectShownNames(projects), [projects]);
  const attention = useMemo(
    () => (summary
      ? attentionRows({ items: summary.attention, jobs: Object.values(jobs), dismissed: dismissedJobs, projectNames })
      : []),
    [summary, jobs, dismissedJobs, projectNames],
  );
  // The project a setup step opens on: the one being worked in, else the first the person can see.
  const setupProjectId = preferredProjectId(projects, activeProjectId) || null;

  // The row opens ITS project, not the list (J1-F10), and makes it the working project.
  // The project's panel is addressable (`/projects?project=<id>`, C4), so a row opens it by URL.
  const openProject = (row: { id: string }) => {
    setActiveProject(row.id);
    navigate(projectPath(row.id));
  };

  return (
    // Two columns that each scroll inside themselves from 1024 px; below it one column, and the page
    // scrolls as a whole (D1) — fixed to the window with each card clipped, a phone showed one row
    // of the projects and the first line of the activity with no way to the rest.
    <div className="flex-grow flex flex-col p-4 sm:p-6 gap-6 lg:overflow-hidden max-lg:overflow-y-auto min-h-0">
      {summaryError != null && (
        <ErrorNotice
          compact
          testId="dashboard-summary-error"
          title={summaryStale ? "Couldn't refresh the workspace summary" : "Couldn't load the workspace summary"}
          error={summaryError}
          onRetry={loadSummary}
        >
          {summaryStale && (
            <span className="text-[11px] text-muted-foreground">{shownFromReadAt(summaryQuery.dataUpdatedAt)}</span>
          )}
        </ErrorNotice>
      )}

      <div id="tour-dashboard-stats">
        <StatStrip tiles={stats} />
      </div>

      {/* What is waiting on a person, each row linked to its fix (J1-F11, J1-P9). Above the setup
          checklist: a failure is more urgent than a step not yet taken. */}
      {summary && (
        <NeedsAttention
          rows={attention}
          moreOnServer={Math.max(0, summary.attentionTotal - summary.attention.length)}
          jobsState={jobsState}
          jobsError={jobsError}
          // The attention list covers every project the person reads, so its all-clear does too.
          calm={summary.datasets > 0 || summary.repositories > 0 || summary.projectSchemas.some((p) => p.activeSchemaVersion !== null)}
        />
      )}

      {/* First-run orientation, from the server's own counts (J1-F2, J1-F3); each step opens its
          page with the person's project selected. */}
      {summary && (projectsKnown || summary.projects === 0) && (
        <GettingStarted guide={orientation(summary, activeProjectId)} projectId={setupProjectId} />
      )}

      {/* Main grid: projects | audit feed */}
      <div className="lg:flex-grow grid grid-cols-1 lg:grid-cols-[1.5fr_1fr] gap-6 lg:overflow-hidden lg:min-h-0">
        <div className="lg:overflow-y-auto">
          <DataTable
            command="Projects"
            columns={projCols}
            rows={recentProjectsMapped}
            onRowClick={openProject}
            emptyMessage={
              projectsStatus === 'error' ? (
                // A failed load is not "No projects yet" (J1-F7): that invited a duplicate.
                <ErrorNotice
                  testId="dashboard-projects-error"
                  title="Couldn't load your projects"
                  error={projectsError}
                  onRetry={() => void load()}
                />
              ) : projectsStatus !== 'ready' ? (
                'loading projects…'
              ) : (
                <div className="flex flex-col items-center gap-3 py-4">
                  <span className="font-mono text-xs text-muted-foreground">
                    No projects yet — projects group your repositories, datasets and products.
                  </span>
                  <button
                    type="button"
                    onClick={() => navigate('/projects', { state: { create: true } })}
                    className="h-8 px-4 rounded-md border border-primary/50 bg-primary/10 text-primary text-[12.5px] font-semibold hover:bg-primary/20 transition-colors cursor-pointer"
                  >
                    + Create project
                  </button>
                </div>
              )
            }
            renderCell={{
              name: (row) => (
                <span className="inline-flex items-center gap-2">
                  <span
                    aria-hidden="true"
                    className="w-1.5 h-1.5 rounded-full shrink-0"
                    style={{ backgroundColor: row.color || 'var(--primary)' }}
                  />
                  {/* A link to the project's panel: the keyboard's way to what a row click does. */}
                  <Link
                    to={projectPath(row.id)}
                    onClick={() => setActiveProject(row.id)}
                    data-row-primary
                    className="text-foreground hover:underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                  >
                    {row.name}
                  </Link>
                </span>
              ),
              status: (row) => (
                <StatusDot variant={row.status.variant} label={row.status.label} />
              ),
              // The full date, not a time of day ("14:32" under "created" made a project from last
              // month read as today's), with the exact instant in UTC on hover (D3).
              createdAt: (row) => (row.createdAt ? <Time at={row.createdAt} precision="date" /> : '—'),
            }}
          />
        </div>

        <div id="tour-dashboard-activity" className="lg:overflow-y-auto">
          {/* Its own read, so its own loading and failure: the summary's notice above does not speak for it. */}
          <RecentActivity />
        </div>
      </div>
    </div>
  );
};
