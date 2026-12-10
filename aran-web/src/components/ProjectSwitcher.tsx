import React, { useEffect, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ChevronDown, FolderKanban } from 'lucide-react';
import { useProjectsStore } from '../stores/projectsStore';
import { Menu, type MenuItem } from './ui/Menu';
import { myRoleLabel, projectShownName } from '@/lib/projectAccess';

/**
 * The working project, on every page, and the one control that changes it from where you are.
 *
 * Every project-scoped page reads the working project from the projects store. Before this the
 * only ways to set it were side effects of something else (opening a project on the Projects
 * page, following a job) or a chooser a page shows only while none is set, so a person could be
 * looking at one project's schema pages with no control in sight that said so or changed it.
 * Choosing here changes the store and nothing else: the page stays, and reads the new project.
 */
export const ProjectSwitcher: React.FC = () => {
  const navigate = useNavigate();
  const projects = useProjectsStore((s) => s.projects);
  const status = useProjectsStore((s) => s.status);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);
  const load = useProjectsStore((s) => s.load);

  // The bar is on every page and not every page loads the list. Only the first read is asked
  // for here; pages that load it themselves share the request through the query cache.
  useEffect(() => {
    if (status === 'idle') void load();
    // `load` is a stable zustand action.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status]);

  const active = projects.find((p) => p.id === activeProjectId) ?? null;

  const items = useMemo<MenuItem[]>(() => [
    ...projects.map((p) => {
      const standing = myRoleLabel(p.myRole);
      const current = p.id === activeProjectId;
      return {
        id: p.id,
        label: projectShownName(p, projects),
        hint: [current ? 'Working project' : null, standing].filter(Boolean).join(' · ') || undefined,
        testId: `project-switcher-item-${p.id}`,
        onSelect: () => setActiveProject(p.id),
      };
    }),
    {
      id: 'all-projects',
      label: projects.length === 0 ? 'Create a project…' : 'All projects…',
      testId: 'project-switcher-all',
      onSelect: () => navigate('/projects'),
    },
  ], [projects, activeProjectId, setActiveProject, navigate]);

  // Nothing to say until the list is known: "Choose a project" during the first load would
  // read as a state the person has to act on.
  if (status === 'idle' || (status === 'loading' && projects.length === 0)) return null;

  const name = active ? projectShownName(active, projects) : null;
  // The span carries the tour's anchor: tours anchor on dedicated ids, never on test ids.
  return (
    <span id="tour-project-switcher" className="inline-flex">
    <Menu
      align="left"
      ariaLabel={name ? `Working project: ${name}. Change project` : 'Choose a working project'}
      triggerTestId="project-switcher"
      triggerClassName={
        'inline-flex items-center gap-1.5 h-8 max-w-[16rem] px-2.5 rounded-md border text-[12.5px] '
        + 'focus:outline-none focus-visible:ring-2 focus-visible:ring-ring cursor-pointer '
        + (name
          ? 'border-border bg-muted/40 text-foreground hover:border-primary/40'
          : 'border-primary/50 bg-primary/10 text-foreground hover:border-primary')
      }
      label={
        <>
          <FolderKanban className="w-3.5 h-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="truncate max-sm:sr-only">{name ?? 'Choose a project'}</span>
          <ChevronDown className="w-3 h-3 shrink-0 text-muted-foreground" aria-hidden="true" />
        </>
      }
      items={items}
    />
    </span>
  );
};
