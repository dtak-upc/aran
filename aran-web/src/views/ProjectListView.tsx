import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import useProjectsStore from '@/stores/projectsStore';
import { useAuthStore } from '@/stores/authStore';
import { ErrorNotice } from '@/components/ErrorNotice';
import { Time } from '@/components/ui/Time';
import { DataTable, Column } from '@/components/DataTable';
import { ListOnboarding } from '@/components/ListOnboarding';
import { ListSearchBox } from '@/components/ListSearchBox';
import { ProjectDetailPanel } from '@/components/ProjectDetailPanel';
import { Dialog } from '@/components/ui/Dialog';
import { StatusDot } from '@/components/StatusDot';
import { Plus, X, ShieldAlert, Loader2, Folder } from 'lucide-react';
import type { Project } from '@/services/types';
import { errorMessage, licenceLimitMessage } from '@/lib/errors';
import { ownerLabel } from '@/lib/projectOwner';
import { projectStatus } from '@/lib/projectStatus';
import { searchWith, useUrlState, useUrlText } from '@/hooks/useUrlState';
import { formatSort, parseSort } from '@/lib/tableSort';
import { myRoleLabel, projectNameInUse, projectShownName } from '@/lib/projectAccess';

export const ProjectListView: React.FC = () => {
  // Selected field by field: `load()` fires several separate `set()` calls, and a
  // whole-store subscription re-renders this whole view on each one.
  const projects = useProjectsStore((s) => s.projects);
  const projectsStatus = useProjectsStore((s) => s.status);
  const projectsLoadError = useProjectsStore((s) => s.loadError);
  const loadProjects = useProjectsStore((s) => s.load);
  const createProject = useProjectsStore((s) => s.create);
  const myUserId = useAuthStore((s) => s.me?.userId ?? null);
  const location = useLocation();
  const navigate = useNavigate();

  const [isCreateOpen, setIsCreateOpen] = useState(false);
  // Search, order and the open project live in the URL (C4, J8-P5): a reload or a shared link
  // shows the same list with the same project open.
  const [search, setSearch] = useUrlText('q');
  const [sortParam, setSortParam] = useUrlState('sort');
  const [projectParam, setProjectParam] = useUrlState('project');
  const selectedProject: Project | null = projects.find((p) => p.id === projectParam) ?? null;
  const setSelectedProject = (p: Project | null) => setProjectParam(p?.id ?? '');
  // A link to a project the person cannot read (removed from it, or never in it) answers as one
  // that names nothing — the server says no more — but silence read as "my work was deleted".
  const projectNotOpenable = projectsStatus === 'ready' && !!projectParam && selectedProject === null;

  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [color, setColor] = useState('#8B5CF6');
  const [formError, setFormError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    loadProjects();
    // `loadProjects` is a stable zustand action, so this still runs once on mount
    // — see DashboardView.tsx's identical effect.
  }, [loadProjects]);

  const colorOptions = ['#8B5CF6', '#10B981', '#3B82F6', '#F59E0B', '#EF4444'];

  const filteredProjects = useMemo(() => {
    // No status filter (J1-F10): every project is ACTIVE — nothing writes another status — so
    // REVIEW and DRAFT never matched anything and ACTIVE matched everything.
    return projects.filter((p) =>
      p.name.toLowerCase().includes(search.toLowerCase()) ||
      (p.handle ?? '').toLowerCase().includes(search.toLowerCase()) ||
      p.description.toLowerCase().includes(search.toLowerCase()));
  }, [projects, search]);

  const rows = useMemo(() => {
    return filteredProjects.map((p, index) => {
      return {
        ...p,
        idx: String(index + 1).padStart(2, '0'),
        createdAtMs: p.createdAt ? Date.parse(p.createdAt) : null,
        shownStatus: projectStatus(p),
        owner: ownerLabel(p.createdBy, myUserId),
        // The caller's standing in the project: an organization owner sees every project, and the
        // ones they are not a member of say so (they read them and manage members, nothing more).
        role: myRoleLabel(p.myRole) ?? '—',
        // Two projects may share a name: the handle, which no two share, goes beside such a
        // name. Compared over every project, so a search cannot make a shared name look alone.
        sharedNameHandle: projectShownName(p, projects) !== p.name ? p.handle : undefined,
      };
    });
  }, [filteredProjects, projects, myUserId]);

  // No privacy column (UI-OD3): PUBLIC was stored and never read, so every project is visible to
  // its members only, and a column saying otherwise was the claim audit J1-F4 caught.
  const columns: Column<(typeof rows)[number]>[] = [
    { key: 'idx',       label: '', srLabel: 'Row', width: '28px',  num: true, mono: true, rowNumber: true },
    { key: 'name',      label: 'project',  mono: true, sortValue: true, sticky: 'left' },
    { key: 'shownStatus', label: 'status', width: '110px' },
    // The creator, not an organization owner: "owner" read as the role of that name.
    { key: 'owner',     label: 'created by', width: '110px', mono: true, sortValue: true },
    { key: 'role',      label: 'your role', width: '110px', mono: true, sortValue: true },
    // Sorted by the instant, not the "3 Sep 2026" it shows.
    { key: 'created',   label: 'created',  width: '90px',  align: 'right', mono: true, sortValue: (r) => r.createdAtMs },
  ];
  const sort = parseSort(sortParam, columns.filter((c) => c.sortValue).map((c) => c.key));

  const handleRowClick = (row: { id: string }) => {
    const proj = projects.find((p) => p.id === row.id) || null;
    setSelectedProject(proj);
  };

  const handleCreateOpen = () => {
    setName('');
    setDescription('');
    setColor(colorOptions[0]);
    setFormError(null);
    setIsCreateOpen(true);
  };

  // Arriving with an intent — the dashboard's "Create a project" step, or a dashboard row that
  // opens its project (J1-F2, J1-F10). Router state, not the URL, so a reload does not repeat
  // it; the state is cleared once acted on.
  const intent = location.state as { create?: boolean; open?: string } | null;
  useEffect(() => {
    if (intent?.create) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      handleCreateOpen();
      navigate('.', { replace: true, state: null });
    }
    // Once per arrival; handleCreateOpen is re-created every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [intent?.create]);
  useEffect(() => {
    if (!intent?.open || projectsStatus !== 'ready') return;
    const found = projects.some((p) => p.id === intent.open);
    // One navigation: the arrival's state cleared and the project put in the address (`?project=`),
    // so it stays open on a reload — two navigations in one tick would leave only the second.
    navigate({ search: searchWith(location.search, 'project', found ? intent.open : '') }, { replace: true, state: null });
  }, [intent?.open, projectsStatus, projects, navigate, location.search]);

  const handleCreateSave = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedName = name.trim();
    if (!trimmedName) {
      setFormError('Project name is required.');
      return;
    }

    setCreating(true);
    setFormError(null);
    try {
      await createProject(trimmedName, description.trim(), color);
      setIsCreateOpen(false);
    } catch (err: unknown) {
      // The server's own sentence (J1-F6) — it used to be a stale closure's fixed "Failed to
      // create project." — and a 402 said with its numbers and the way on.
      setFormError(licenceLimitMessage(err) ?? errorMessage(err, 'Failed to create project.'));
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="flex-grow flex flex-col p-4 sm:p-6 gap-6 min-h-0 relative">
      {/* Toolbar */}
      <div id="tour-projects-header" className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-4 shrink-0">
        <ListSearchBox
          label="Search projects"
          testId="projects-search"
          placeholder="Search projects..."
          value={search}
          onChange={setSearch}
          shown={rows.length}
          total={projects.length}
        />

        <div className="flex items-center gap-1.5 font-mono text-[10.5px]">
          <button
            id="tour-projects-new"
            type="button"
            onClick={handleCreateOpen}
            data-testid="projects-new-button"
            className="ml-1 inline-flex items-center gap-1.5 h-8 px-4 rounded-md bg-primary font-semibold text-primary-foreground hover:bg-primary/90 transition-colors uppercase tracking-wider"
          >
            <Plus size={12} />
            Create project
          </button>
        </div>
      </div>

      {projectNotOpenable && (
        <div role="status" data-testid="projects-not-openable"
          className="shrink-0 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs text-foreground">
          <span>
            You cannot open this project. It may not exist, or you are not a member of it. Ask one of its
            admins or an organization owner to add you.
          </span>
          <button type="button" onClick={() => setProjectParam('')}
            className="underline underline-offset-2 hover:no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary">
            Show my projects
          </button>
        </div>
      )}

      {/* Table */}
      <div id="tour-projects-list" className="flex-grow overflow-y-auto">
        <DataTable
          command="Projects"
          columns={columns}
          rows={rows}
          onRowClick={handleRowClick}
          getRowTestId={(row) => `projects-row-${row.name}`}
          sort={sort}
          onSortChange={(next) => setSortParam(formatSort(next) ?? '')}
          emptyMessage={
            projectsStatus === 'error' ? (
              // A failed load is not "No projects found" (J1-F7, FRONTEND-6): that invited a
              // duplicate of a project that exists.
              <ErrorNotice
                testId="projects-load-error"
                title="Couldn't load your projects"
                error={projectsLoadError}
                onRetry={() => void loadProjects()}
              />
            ) : projectsStatus !== 'ready' ? (
              <div className="flex flex-col items-center gap-3 text-muted-foreground">
                <Loader2 className="animate-spin w-8 h-8 text-primary opacity-50" />
                <span className="font-mono text-xs uppercase tracking-widest">Loading Projects...</span>
              </div>
            ) : (
              <ListOnboarding
                icon={Folder}
                title="No projects found"
                body="A project holds the repositories, datasets, alignments and constraints of one integration model, and a schema of its own. Its members and the organization’s owners query that schema."
                actionLabel="Create project"
                onAction={handleCreateOpen}
              />
            )
          }
          renderCell={{
            // The day, with the exact instant in UTC on hover (D3); sorted by the instant.
            created: (row) => (row.createdAt ? <Time at={row.createdAt} precision="date" /> : '—'),
            // The full id on hover for "someone else" (J1-F10) — the detail panel has it selectable.
            owner: (row) => (
              <span title={row.createdBy && row.owner !== 'you' ? row.createdBy : undefined}>{row.owner}</span>
            ),
            role: (row) => (
              <span data-testid={`projects-role-${row.name}`}
                className={row.myRole === 'OWNER_NOT_MEMBER' ? 'text-muted-foreground italic' : undefined}>
                {row.role}
              </span>
            ),
            name: (row) => (
              <span className="inline-flex items-center gap-2">
                <span
                  aria-hidden="true"
                  className="w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ backgroundColor: row.color || 'var(--primary)' }}
                />
                {/* A link that opens the project's panel (`?project=`, J2-F28's pattern): reachable
                    by keyboard, shareable, and the row's arrow-key target. */}
                <Link
                  to={{ search: searchWith(location.search, 'project', row.id) }}
                  replace
                  data-row-primary
                  data-testid={`projects-open-${row.name}`}
                  className="text-foreground hover:underline underline-offset-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring rounded-sm"
                >
                  {row.name}
                </Link>
                {row.sharedNameHandle && (
                  <span className="text-muted-foreground" data-testid={`projects-handle-${row.id}`}>
                    · {row.sharedNameHandle}
                  </span>
                )}
              </span>
            ),
            shownStatus: (row) => (
              <StatusDot variant={row.shownStatus.variant} label={row.shownStatus.label} />
            ),
          }}
        />
      </div>

      {/* Detail panel */}
      {/* J1-F18: the shared Dialog as a sheet — a click inside no longer closes it, Escape
          does, focus is trapped and returned, and it is announced as a named dialog. */}
      {selectedProject && (
        <Dialog
          open
          variant="sheet"
          onClose={() => setSelectedProject(null)}
          label={`Project ${selectedProject.name}`}
        >
          <ProjectDetailPanel
            project={selectedProject}
            onClose={() => setSelectedProject(null)}
          />
        </Dialog>
      )}

      {/* Create modal */}
      {isCreateOpen && (
        <CreateProjectModal
          name={name}
          onName={setName}
          description={description}
          onDescription={setDescription}
          color={color}
          colorOptions={colorOptions}
          onColor={setColor}
          formError={formError}
          nameInUse={projectNameInUse(name, projects)}
          creating={creating}
          onSubmit={handleCreateSave}
          onClose={() => setIsCreateOpen(false)}
        />
      )}
    </div>
  );
};

/**
 * The create form. Split out of the view so its content can be rendered by a test — the modal is
 * otherwise only reachable by a click, which `renderToStaticMarkup` cannot make. Markup and testids
 * are unchanged; `ProjectsPage` drives them.
 */
export const CreateProjectModal: React.FC<{
  name: string;
  onName: (v: string) => void;
  description: string;
  onDescription: (v: string) => void;
  color: string;
  colorOptions: string[];
  onColor: (c: string) => void;
  formError: string | null;
  /** A project the person can read already has this name. Said, never refused: a name is a
   *  label two projects may share, and the note is what keeps a second one from being a slip. */
  nameInUse?: boolean;
  creating: boolean;
  onSubmit: (e: React.FormEvent) => void;
  onClose: () => void;
}> = ({
  name, onName, description, onDescription, color, colorOptions, onColor, formError, nameInUse = false,
  creating, onSubmit, onClose,
}) => {
  const nameRef = useRef<HTMLInputElement>(null);
  return (
  // On the one Dialog (UI audit J8-F20): a role="button" backdrop used to close the form on Enter
  // or Space anywhere it was not stopped, with no Escape and no focus moved in or back. Focus
  // starts in the name — the one field the form needs — not on the header's close button.
  <Dialog open onClose={() => { if (!creating) onClose(); }} label="Create project" testId="projects-create-dialog"
    initialFocusRef={nameRef}>
    <form
      onSubmit={onSubmit}
      className="relative w-full text-foreground"
    >
      <div className="flex items-center justify-between border-b border-border bg-muted/20 px-5 py-3">
        <h2 className="font-mono text-xs uppercase tracking-widest text-foreground font-semibold flex items-center gap-1.5">
          <span className="text-primary font-bold">#</span>
          create project
        </h2>
        <button
          type="button"
          onClick={onClose}
          disabled={creating}
          aria-label="Close"
          className="text-muted-foreground hover:text-foreground transition-colors disabled:opacity-40"
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>

      <div className="px-5 py-4 space-y-4">
        <div className="space-y-1">
          <label htmlFor="project-name" className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            project name
          </label>
          <input
            ref={nameRef}
            id="project-name"
            type="text"
            value={name}
            onChange={(e) => onName(e.target.value)}
            disabled={creating}
            placeholder="e.g. Health Records Schema"
            data-testid="projects-name-input"
            aria-describedby={nameInUse ? 'project-name-in-use' : undefined}
            className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
          />
          {nameInUse && (
            <p id="project-name-in-use" role="status" data-testid="projects-name-in-use" className="text-[11px] text-muted-foreground">
              You already have a project with this name. Creating this one makes a second; the list shows each one&rsquo;s handle to tell them apart.
            </p>
          )}
        </div>

        <div className="space-y-1">
          <label htmlFor="project-description" className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            description
          </label>
          <textarea
            id="project-description"
            value={description}
            onChange={(e) => onDescription(e.target.value)}
            disabled={creating}
            rows={3}
            placeholder="Summarize project integration goals..."
            data-testid="projects-description-input"
            className="w-full rounded-md border border-border bg-background px-3 py-2 font-mono text-sm text-foreground resize-none focus:outline-none focus:ring-1 focus:ring-primary disabled:opacity-50"
          />
        </div>

        {/* UI-OD3: no visibility choice. PUBLIC was stored and never read — a "public" project was
            as invisible to the team as any other — so the option left and the form says what is
            true instead. */}
        <p className="text-[11px] leading-relaxed text-muted-foreground" data-testid="projects-visibility-note">
          Only its members and the organization's owners see a project. You are its first member and its
          admin; add colleagues, as viewers, editors or admins, from the project's Members section.
        </p>

        <div className="space-y-1.5">
          <div className="block font-mono text-[10px] uppercase tracking-widest text-muted-foreground">
            identity highlight
          </div>
          <div className="flex gap-2.5">
            {colorOptions.map((c) => (
              <button
                key={c}
                type="button"
                onClick={() => onColor(c)}
                aria-label={`Highlight color ${c}`}
                aria-pressed={color === c}
                className={`w-6 h-6 rounded-full border-2 transition-all shrink-0 ${
                  color === c
                    ? 'border-foreground scale-110 shadow-lg'
                    : 'border-transparent scale-100 hover:scale-105'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        {formError && (
          <div className="flex items-center gap-2 font-mono text-xs text-error">
            <ShieldAlert size={14} className="shrink-0" />
            <span>{formError}</span>
          </div>
        )}
      </div>

      <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3 bg-muted/5">
        <button
          type="button"
          onClick={onClose}
          disabled={creating}
          className="rounded-md border border-border px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-muted-foreground hover:text-foreground hover:border-foreground transition-colors disabled:opacity-40"
        >
          cancel
        </button>
        <button
          type="submit"
          disabled={creating || !name.trim()}
          data-testid="projects-submit"
          className="flex items-center gap-2 rounded-md bg-primary px-4 py-1.5 font-mono text-xs uppercase tracking-widest text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-60"
        >
          {creating && <Loader2 size={12} className="animate-spin" />}
          create
        </button>
      </div>
    </form>
  </Dialog>
  );
};
