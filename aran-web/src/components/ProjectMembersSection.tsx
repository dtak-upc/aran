import React, { useCallback, useEffect, useState } from 'react';
import { Loader2, UserMinus, UserPlus, Users } from 'lucide-react';
import { api } from '@/services/api';
import { useAuthStore } from '@/stores/authStore';
import { errorMessage } from '@/lib/errors';
import {
  addCandidates, isLastAdmin, lastAdminNote, memberLines, PROJECT_ROLES, removeConsequences, removeThenFollowUp,
  roleChangeConfirmation, roleChangedMessage, roleLabel, type ProjectMemberLine,
} from '@/lib/projectMembers';
import { useProjectsStore } from '@/stores/projectsStore';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import type { Project, ProjectMember, ProjectRole, TenantMember } from '@/services/types';

/**
 * Who can see a project and with which role, and — for a project admin or an organization owner —
 * the controls to change it (audit J1-F4).
 *
 * A project is visible only to its members and to the organization's owners; `PUBLIC` was stored
 * and never read, so it left the UI (UI-OD3) and this section is the one way to share a project.
 * Removing someone asks first and names what it does. The project's last admin can be neither
 * removed nor demoted (the server answers 409), so the controls say so before anyone tries.
 *
 * Removing yourself ends your view of the project, so the section hands that back to its host
 * (`onSelfRemoved`) rather than reloading a list it can no longer read.
 */
export const ProjectMembersSection: React.FC<{
  project: Project;
  onSelfRemoved?: () => void;
  /** The organization's members as this section read them (null when unreadable), for the host to name people by. */
  onTenantMembers?: (members: TenantMember[] | null) => void;
}> = ({
  project, onSelfRemoved, onTenantMembers,
}) => {
  const me = useAuthStore((s) => s.me);
  const canManage = useProjectPermissions(project.id).canManageMembers;
  const reloadProjects = useProjectsStore((s) => s.load);

  const [projectMembers, setProjectMembers] = useState<ProjectMember[] | null>(null);
  /** Null when the organization's list could not be read — distinct from an empty one. */
  const [tenantMembers, setTenantMembers] = useState<TenantMember[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<ProjectMemberLine | null>(null);
  const [changing, setChanging] = useState<{ line: ProjectMemberLine; role: ProjectRole } | null>(null);
  /** What the last change did: a role select commits with one gesture, so its result is said. */
  const [status, setStatus] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const [pm, tm] = await Promise.all([
        api.listProjectMembers(project.id),
        // Names only: a failure here leaves ids on screen, which is still the truth — but it is
        // a failure, kept as null, never an empty organization.
        api.listTenantMembers().catch(() => null),
      ]);
      setProjectMembers(pm);
      setTenantMembers(tm);
      onTenantMembers?.(tm);
    } catch (e) {
      setLoadError(errorMessage(e, 'Could not load the members of this project.'));
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the host's callback is not a reason to read again
  }, [project.id]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const add = async (userId: string, role: ProjectRole) => {
    setBusy(true);
    setActionError(null);
    setStatus(null);
    try {
      await api.addProjectMember(project.id, userId, role);
      await load();
      // As for a role change: an owner who adds themself must see the role, and get the controls,
      // they now hold, not "Not a member" until the page is reloaded.
      if (userId === me?.userId) void reloadProjects();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const changeRole = async (line: ProjectMemberLine, role: ProjectRole) => {
    setBusy(true);
    setActionError(null);
    setStatus(null);
    try {
      await api.setProjectMemberRole(project.id, line.userId, role);
      setChanging(null);
      setStatus(roleChangedMessage(line, role, project.name));
      await load();
      // Your own role is what the project list shows you as yours, and what decides which of
      // these controls you still have.
      if (line.isSelf) void reloadProjects();
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    setBusy(true);
    setActionError(null);
    try {
      await removeThenFollowUp(removing, {
        remove: (userId) => api.removeProjectMember(project.id, userId),
        reload: load,
        onSelfRemoved,
      });
      setRemoving(null);
    } catch (e) {
      setActionError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ProjectMembersList
        projectName={project.name}
        lines={projectMembers === null ? null : memberLines(projectMembers, tenantMembers, me?.userId ?? null)}
        candidates={projectMembers === null || tenantMembers === null ? [] : addCandidates(tenantMembers, projectMembers)}
        namesUnavailable={projectMembers !== null && tenantMembers === null}
        canManage={canManage}
        busy={busy}
        loadError={loadError}
        actionError={removing || changing ? null : actionError}
        onRetry={() => void load()}
        onAdd={(userId, role) => void add(userId, role)}
        onChangeRole={(line, role) => {
          if (roleChangeConfirmation(line, role, project.name)) {
            setActionError(null);
            setChanging({ line, role });
          } else {
            void changeRole(line, role);
          }
        }}
        onRemove={(line) => { setActionError(null); setStatus(null); setRemoving(line); }}
        status={status}
      />
      {changing && (() => {
        const confirmation = roleChangeConfirmation(changing.line, changing.role, project.name)!;
        return (
          <ConfirmDialog
            open
            title={confirmation.title}
            consequences={confirmation.consequences}
            confirmLabel={confirmation.confirmLabel}
            busy={busy}
            error={actionError}
            onConfirm={() => void changeRole(changing.line, changing.role)}
            onCancel={() => setChanging(null)}
            testId="project-member-role"
          />
        );
      })()}
      {removing && (
        <ConfirmDialog
          open
          title={`Remove ${removing.name} from ${project.name}?`}
          consequences={removeConsequences(removing)}
          confirmLabel="Remove from project"
          busy={busy}
          error={actionError}
          onConfirm={() => void remove()}
          onCancel={() => setRemoving(null)}
          testId="project-member-remove"
        />
      )}
    </>
  );
};

const LAST_ADMIN_NOTE = 'project-members-last-admin';

/** The presentational half — exported for the render test. */
export const ProjectMembersList: React.FC<{
  projectName: string;
  lines: ProjectMemberLine[] | null;
  candidates: TenantMember[];
  /** The organization's member list could not be read: names are ids, and Add cannot offer anyone. */
  namesUnavailable?: boolean;
  canManage: boolean;
  busy: boolean;
  loadError: string | null;
  actionError: string | null;
  onRetry: () => void;
  onAdd: (userId: string, role: ProjectRole) => void;
  onChangeRole?: (line: ProjectMemberLine, role: ProjectRole) => void;
  onRemove: (line: ProjectMemberLine) => void;
  /** What the last change did, announced. */
  status?: string | null;
}> = ({ projectName, lines, candidates, namesUnavailable = false, canManage, busy, loadError, actionError, onRetry, onAdd, onChangeRole, onRemove, status = null }) => {
  const [selected, setSelected] = useState('');
  const [newRole, setNewRole] = useState<ProjectRole>('VIEWER');
  const lastAdmin = lines && canManage ? lastAdminNote(lines) : null;

  return (
    <section className="space-y-2" aria-labelledby="project-members-heading" data-testid="project-members">
      <h4 id="project-members-heading" className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
        <Users className="w-3.5 h-3.5" aria-hidden="true" />
        Members{lines ? ` (${lines.length})` : ''}
      </h4>

      {/* A failed read is said whether or not an older list is on screen: a reload that fails
          after Add or Remove must not leave the old list reading as the result. */}
      {loadError && (
        <div role="alert" className="rounded-md border border-error/40 bg-error/10 p-2 text-[11px] text-error space-y-1.5">
          <p>
            {loadError}
            {lines !== null && ' The list below is from before, and may not show the latest change.'}
          </p>
          <button type="button" onClick={onRetry} className="underline underline-offset-2 font-medium">
            Retry
          </button>
        </div>
      )}
      {namesUnavailable && !loadError && (
        <div role="alert" className="rounded-md border border-border bg-muted/40 p-2 text-[11px] text-muted-foreground space-y-1.5">
          <p>Could not load the organization’s members, so members are shown by id and nobody can be added.</p>
          <button type="button" onClick={onRetry} className="underline underline-offset-2 font-medium text-foreground">
            Retry
          </button>
        </div>
      )}
      {lines === null && !loadError && (
        <p role="status" className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
          <Loader2 className="w-3 h-3 animate-spin" aria-hidden="true" /> Loading members…
        </p>
      )}

      {lines && (
        <ul className="space-y-1">
          {lines.map((line) => (
            <li key={line.userId} className="flex items-center gap-2 text-[11px]" data-testid={`project-member-${line.userId}`}>
              <span className="min-w-0 flex-1 truncate">
                <span className="text-foreground">{line.name}</span>
                {line.isSelf && <span className="text-muted-foreground"> (you)</span>}
                {line.email && <span className="block truncate text-[10px] text-muted-foreground">{line.email}</span>}
                {line.known === false && <span className="block text-[10px] text-muted-foreground">no longer in the organization</span>}
              </span>
              {canManage ? (
                <select
                  value={line.role}
                  onChange={(e) => onChangeRole?.(line, e.target.value as ProjectRole)}
                  disabled={busy || isLastAdmin(line, lines)}
                  title={isLastAdmin(line, lines)
                    ? 'The last admin keeps the admin role — make another member an admin first'
                    : `Role of ${line.name}`}
                  aria-describedby={isLastAdmin(line, lines) ? LAST_ADMIN_NOTE : undefined}
                  aria-label={`Role of ${line.name} in ${projectName}`}
                  className="shrink-0 h-6 rounded-md border border-border bg-background px-1 text-[11px] text-foreground disabled:opacity-60"
                >
                  {PROJECT_ROLES.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}
                </select>
              ) : (
                <span className="shrink-0 text-[10px] font-mono uppercase tracking-wider text-muted-foreground">
                  {roleLabel(line.role)}
                </span>
              )}
              {canManage && (
                <button
                  type="button"
                  onClick={() => onRemove(line)}
                  disabled={busy || isLastAdmin(line, lines)}
                  title={isLastAdmin(line, lines) ? 'The last admin cannot be removed — make another member an admin first' : `Remove ${line.name}`}
                  aria-describedby={isLastAdmin(line, lines) ? LAST_ADMIN_NOTE : undefined}
                  aria-label={`Remove ${line.name} from ${projectName}`}
                  className="shrink-0 rounded border border-border p-1 text-muted-foreground hover:text-error hover:border-error/40 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <UserMinus className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}

      {lastAdmin && (
        <p id={LAST_ADMIN_NOTE} className="text-[10.5px] text-muted-foreground">{lastAdmin}</p>
      )}

      {lines && canManage && (
        <form
          className="flex items-center gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            if (selected) {
              onAdd(selected, newRole);
              setSelected('');
            }
          }}
        >
          <select
            value={selected}
            onChange={(e) => setSelected(e.target.value)}
            disabled={busy || candidates.length === 0}
            aria-label={`Add a member to ${projectName}`}
            className="min-w-0 flex-1 h-7 rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground"
          >
            <option value="">
              {namesUnavailable ? 'Could not load the organization’s members'
                : candidates.length === 0 ? 'Everyone in the organization is a member' : 'Add someone…'}
            </option>
            {candidates.map((m) => (
              <option key={m.userId} value={m.userId}>{m.displayName} — {m.email}</option>
            ))}
          </select>
          <select
            value={newRole}
            onChange={(e) => setNewRole(e.target.value as ProjectRole)}
            disabled={busy || candidates.length === 0}
            aria-label={`Role for the new member of ${projectName}`}
            className="shrink-0 h-7 rounded-md border border-border bg-background px-1.5 text-[11px] text-foreground"
          >
            {PROJECT_ROLES.map((r) => <option key={r.role} value={r.role}>{r.label}</option>)}
          </select>
          <button
            type="submit"
            disabled={busy || !selected}
            className="inline-flex h-7 items-center gap-1 rounded-md border border-border px-2 text-[11px] font-medium text-foreground hover:border-primary/40 disabled:opacity-40"
          >
            <UserPlus className="w-3.5 h-3.5" aria-hidden="true" /> Add
          </button>
        </form>
      )}

      {actionError && <p role="alert" className="text-[11px] text-error">{actionError}</p>}
      {/* Always in the accessibility tree (sr-only while empty, never display:none): a live region
          that appears with its text is not announced by NVDA or JAWS. */}
      <p role="status" className={status ? 'text-[11px] text-foreground' : 'sr-only'} data-testid="project-members-status">{status}</p>

      <p className="text-[10.5px] leading-relaxed text-muted-foreground">
        {PROJECT_ROLES.map((r) => `${r.label}: ${r.means}.`).join(' ')}{' '}
        {canManage
          ? 'Only members and organization owners see a project. Someone new to the organization sees no project until they are added to one.'
          : 'Only members and organization owners see a project. A project admin or an organization owner can change who is in it.'}
      </p>
    </section>
  );
};
