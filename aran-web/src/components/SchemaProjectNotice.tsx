import React from 'react';
import { Link } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { CHOOSE_PROJECT_SENTENCE, useProjectsStore, type SchemaProject } from '@/stores/projectsStore';
import { projectChoiceLabel } from '@/lib/projectAccess';

/**
 * What a page that reads one project's schema shows while it has no project to read: the project
 * list still loading, a list that could not be read, a person with no project at all, or one with
 * several who has chosen none. The last two are answers, not waits, and say what to do next.
 *
 * `testId` names the paragraph; the state rides on `data-state` so a test can tell them apart.
 */
export const SchemaProjectNotice: React.FC<{
  project: Exclude<SchemaProject, { state: 'chosen' }>;
  testId: string;
  className?: string;
}> = ({ project, testId, className = 'text-[12px] text-muted-foreground' }) => {
  const projects = useProjectsStore((s) => s.projects);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);
  const load = useProjectsStore((s) => s.load);
  const error = useProjectsStore((s) => s.error);

  switch (project.state) {
    case 'loading':
      return (
        <p role="status" data-testid={testId} data-state="loading" className={`flex items-center gap-2 ${className}`}>
          <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Reading your projects…
        </p>
      );
    case 'error':
      return (
        <p role="alert" data-testid={testId} data-state="error" className={className}>
          {error ?? 'Failed to load projects'}: each project has a schema of its own, so there is none to read.{' '}
          <button type="button" className="text-primary hover:underline" onClick={() => void load()}>Try again</button>
        </p>
      );
    case 'none':
      return (
        <p role="status" data-testid={testId} data-state="none" className={className}>
          You have no project yet, so there is no schema to read: each project has a schema of its own.{' '}
          <Link to="/projects" state={{ create: true }} className="text-primary hover:underline">Create a project</Link> first.
        </p>
      );
    case 'unchosen':
      return (
        <p role="status" data-testid={testId} data-state="unchosen" className={`flex flex-wrap items-center gap-2 ${className}`}>
          <span>{CHOOSE_PROJECT_SENTENCE}</span>
          <select
            aria-label="Project"
            data-testid={`${testId}-choose`}
            className="bg-muted border border-border rounded px-2 py-1 text-[11px] font-mono text-foreground"
            value=""
            onChange={(e) => setActiveProject(e.target.value || null)}
          >
            <option value="">— select a project —</option>
            {projects.map((p) => <option key={p.id} value={p.id}>{projectChoiceLabel(p, projects)}</option>)}
          </select>
          <span>or open <Link to="/projects" className="text-primary hover:underline">Projects</Link>.</span>
        </p>
      );
  }
};
