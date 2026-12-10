import React from 'react';
import { useProjectsStore } from '@/stores/projectsStore';
import { PROJECT_SCOPES, useProjectScope } from '@/hooks/useProjectScope';
import { projectShownName } from '@/lib/projectAccess';

/** The two-way switch beside a list's other filters. Absent when there is nothing to choose. */
export const ProjectScopeFilter: React.FC<{ noun: string; testIdPrefix: string }> = ({ noun, testIdPrefix }) => {
  const projects = useProjectsStore((s) => s.projects);
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const { scope, setScope } = useProjectScope();
  const active = projects.find((p) => p.id === activeProjectId);
  if (!active || projects.length < 2) return null;

  const option = (value: (typeof PROJECT_SCOPES)[number], label: string) => (
    <button
      type="button"
      data-testid={`${testIdPrefix}-scope-${value}`}
      aria-pressed={scope === value}
      onClick={() => setScope(value)}
      className={`h-8 px-2.5 max-w-[14rem] truncate rounded-md border text-[11px] font-sans cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
        scope === value
          ? 'border-primary/50 bg-primary/10 text-foreground font-semibold'
          : 'border-border text-muted-foreground hover:text-foreground'}`}
    >
      {label}
    </button>
  );
  return (
    <div role="group" aria-label={`Which projects' ${noun} to list`} className="inline-flex items-center gap-1 mr-2">
      {option('project', projectShownName(active, projects))}
      {option('all', 'All projects')}
    </div>
  );
};
