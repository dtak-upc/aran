import React from 'react';
import { Link } from 'react-router-dom';
import { Eye } from 'lucide-react';
import { useProjectPermissionsOf } from '@/hooks/useProjectPermissions';
import { useProjectsStore } from '@/stores/projectsStore';
import { OWNER_OUTSIDE_REASON, projectShownNames, readOnlyNoteId } from '@/lib/projectAccess';

/**
 * The one visible reason a page's changing controls are disabled for someone who reads the project
 * and may not change it (a viewer, an organization owner who is not a member). A disabled button
 * takes neither focus nor hover in every browser, so a `title` on it alone would reach nobody on a
 * keyboard or a touch screen: the sentence sits on the page, and each disabled control points at it
 * with `aria-describedby` (`readOnlyProps` in `lib/projectAccess`).
 *
 * Renders nothing when there is no reason. Foreground text on a muted tint keeps WCAG AA in both
 * skins.
 */
export const ReadOnlyNote: React.FC<{ id: string; reason: string | null; className?: string; children?: React.ReactNode }> = ({
  id, reason, className = '', children,
}) => {
  if (!reason) return null;
  return (
    <p
      id={id}
      role="note"
      data-testid="read-only-note"
      className={`flex items-start gap-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs text-foreground ${className}`}
    >
      <Eye size={13} aria-hidden="true" className="mt-0.5 shrink-0 text-muted-foreground" />
      <span>{reason}{children}</span>
    </p>
  );
};

/** The sentence sends an owner to the project's Members; the link takes them there. */
export const MembersLink: React.FC<{ projectId: string; projectName: string; reason: string | null }> = ({
  projectId, projectName, reason,
}) => reason !== OWNER_OUTSIDE_REASON ? null : (
  <>
    {' '}
    <Link to={`/projects?project=${encodeURIComponent(projectId)}`} className="underline underline-offset-2 hover:no-underline">
      Open its members<span className="sr-only"> ({projectName})</span>
    </Link>
  </>
);

/**
 * A list whose rows belong to several projects: one note per project the caller reads and may not
 * change, each naming its project, so a disabled row action points at the sentence for its own.
 */
export const ReadOnlyProjectsNote: React.FC<{ idPrefix: string; projectIds: readonly string[]; className?: string }> = ({
  idPrefix, projectIds, className = '',
}) => {
  const permissionsOf = useProjectPermissionsOf();
  const projects = useProjectsStore((s) => s.projects);
  const shownNames = projectShownNames(projects);
  const lines = [...new Set(projectIds)]
    .map((id) => ({ id, reason: permissionsOf(id).readOnlyReason, name: shownNames[id] ?? id }))
    .filter((l): l is { id: string; reason: string; name: string } => l.reason !== null)
    .sort((a, b) => a.name.localeCompare(b.name));
  if (lines.length === 0) return null;
  return (
    <div className={`flex flex-col gap-1.5 ${className}`}>
      {lines.map((l) => (
        <ReadOnlyNote key={l.id} id={readOnlyNoteId(idPrefix, l.id)} reason={`${l.name}: ${l.reason}`}>
          <MembersLink projectId={l.id} projectName={l.name} reason={l.reason} />
        </ReadOnlyNote>
      ))}
    </div>
  );
};
