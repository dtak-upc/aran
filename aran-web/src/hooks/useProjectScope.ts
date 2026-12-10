import { useProjectsStore } from '@/stores/projectsStore';
import { useUrlChoice } from '@/hooks/useUrlState';

export const PROJECT_SCOPES = ['project', 'all'] as const;

/**
 * Which projects' rows a workspace-wide list shows: the working project's, or every project's.
 *
 * Repositories and Datasets are read across every project the person can read. With a working
 * project chosen in the top bar, a list that ignored it showed another project's rows beside a
 * switcher that named this one. The default is therefore the working project; "All projects"
 * (`?scope=all`, kept in the address like the other filters) is the cross-project list.
 * With no working project there is nothing to narrow to, and the list is every project's.
 */
export function useProjectScope(): {
  /** The project to keep rows of, or null for every project. */
  projectId: string | null;
  scope: (typeof PROJECT_SCOPES)[number];
  setScope: (next: (typeof PROJECT_SCOPES)[number]) => void;
} {
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const [scope, setScope] = useUrlChoice('scope', PROJECT_SCOPES, 'project');
  return { projectId: scope === 'all' ? null : activeProjectId, scope, setScope };
}
