import React, { useEffect, useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { api } from '@/services/api';
import { queries } from '@/services/queries';
import { queryKeys } from '@/services/queryKeys';
import { useSchemaVersions } from '@/hooks/queries';
import { useProjectsStore, useSchemaProject } from '@/stores/projectsStore';
import { SchemaProjectNotice } from '@/components/SchemaProjectNotice';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { projectShownNames, readOnlyProps } from '@/lib/projectAccess';
import { MembersLink, ReadOnlyNote } from '@/components/ReadOnlyNote';
import { useUrlState } from '@/hooks/useUrlState';
import { classPath } from '@/lib/objectPaths';
import { errorMessage, mayStillBeRunning } from '@/lib/errors';
import { CmdHeader } from '@/components/CmdHeader';
import { CONCEPTS } from '@/lib/concepts';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { PromoteConfirmDialog } from '@/components/PromoteConfirmDialog';
import { SchemaDiffList } from '@/components/SchemaDiffList';
import { formatDateTime } from '@/lib/format';
import { Chip, type ChipTone } from '@/components/ui/Chip';
import { Time } from '@/components/ui/Time';
import { Table, type TableColumn } from '@/components/ui/Table';
import { rollbackConsequences } from '@/lib/rollbackConsequences';
import { LiveStatus } from '@/components/LiveStatus';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { describeVersionActionTimeout, promotedLive, type VersionAction, type VersionActionCheck } from '@/lib/versionActionOutcome';
import { RotateCw } from 'lucide-react';
import type { SchemaVersion, SchemaDiff } from '@/services/types';

/**
 * VersionsView (M7).
 *
 * Makes the GraphVersion machinery visible: a history table, a class/property-level
 * diff between any two selected versions, promotion with notes, and rollback of a
 * HISTORICAL version. Every row here is a real version of the active project's schema —
 * each project has a schema of its own; nothing is invented.
 */

const STATUS_TONES: Record<string, ChipTone> = {
  ACTIVE: 'success',
  DRAFT: 'warning',
  HISTORICAL: 'info',
};

/**
 * `data-testid="version-status-badge"` is a plain attribute addition for the e2e suite: the
 * view-local signal that a version actually went ACTIVE, read by the versions page object and
 * kept as a second signal by AlignmentsPage.promote().
 */
const StatusBadge: React.FC<{ status: string }> = ({ status }) => (
  <Chip data-testid="version-status-badge" tone={STATUS_TONES[status] ?? 'neutral'}>
    {status}
  </Chip>
);

/** Who created a version, by name (J4-F18) — never the id the history used to show. */
function authorOf(v: SchemaVersion): string {
  if (v.createdByName) return v.createdByName;
  return v.createdBy ? 'an account no longer here' : '—';
}

// The server's order until a heading is pressed. The checkbox picks a row for the diff, so it is
// where the arrow keys land.
const VERSION_COLUMNS: TableColumn<SchemaVersion>[] = [
  { key: 'select', label: '', srLabel: 'Compare', width: '2rem' },
  { key: 'version', label: 'version', sortValue: (v) => v.versionNumber },
  { key: 'status', label: 'status' },
  { key: 'created', label: 'created', sortValue: (v) => v.createdAt },
  { key: 'by', label: 'by' },
  { key: 'promoted', label: 'promoted', sortValue: (v) => v.promotedAt },
  { key: 'notes', label: 'notes' },
  { key: 'actions', label: 'actions', align: 'right', sticky: 'right' },
];

/** A draft the server says it would not promote — replaced by a newer compile, or already promoted. */
const promoteRefused = (v: SchemaVersion) => v.status === 'DRAFT' && v.canPromote === false;

/**
 * The refused drafts grouped by the server's sentence, in list order. A rebuild leaves the draft
 * it replaced behind for good, so one note per draft would pile up above the table.
 */
function refusalNotes(versions: SchemaVersion[]): Array<{ id: string; numbers: number[]; reason: string }> {
  const notes: Array<{ id: string; numbers: number[]; reason: string }> = [];
  for (const v of versions.filter(promoteRefused)) {
    const reason = v.promoteRefusal ?? '';
    const note = notes.find((n) => n.reason === reason);
    if (note) note.numbers.push(v.versionNumber);
    else notes.push({ id: `version-promote-refusal-${notes.length}`, numbers: [v.versionNumber], reason });
  }
  return notes;
}

const versionList = (numbers: number[]) => {
  const names = numbers.map((n) => `v${n}`);
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
};

/** A stable empty list, so the memos below do not recompute every render while nothing is read. */
const NO_VERSIONS: SchemaVersion[] = [];

export const VersionsView: React.FC = () => {
  // Server state in the query cache (UI Tier C7): a promote or rollback anywhere — here, from
  // Alignments, or another tab of this browser — re-reads it (lib/cacheInvalidation.ts), and a
  // return visit paints the last answer while it re-reads (J8-F18). Only the first read is
  // "loading": a re-read after a promote keeps the table on screen.
  const queryClient = useQueryClient();
  const schemaProject = useSchemaProject();
  const projectId = schemaProject.state === 'chosen' ? schemaProject.projectId : null;
  // Promote is a change; rollback stays as the server answers it per version (`canRollBack`),
  // because an organization owner may roll back a project they cannot otherwise change.
  const { readOnlyReason } = useProjectPermissions(projectId);
  const projects = useProjectsStore((s) => s.projects);
  const projectName = projectId ? projectShownNames(projects)[projectId] ?? null : null;
  const versionsQuery = useSchemaVersions(projectId);
  const versions = versionsQuery.data ?? NO_VERSIONS;
  const loading = !!projectId && versionsQuery.isPending;
  const error = versionsQuery.error != null && !versionsQuery.isFetching
    ? errorMessage(versionsQuery.error, 'Failed to load schema versions.')
    : null;
  /** What a re-read of the list said, put where every view of the list reads it. */
  const setVersions = (fresh: SchemaVersion[]) => projectId && queryClient.setQueryData(queryKeys.projectSchemaVersions(projectId), fresh);

  const byId = useMemo(() => new Map(versions.map((v) => [v.id, v])), [versions]);
  const refusals = useMemo(() => refusalNotes(versions), [versions]);

  // Diff selection: up to two version ids (a → b), kept in the address by version number —
  // `?compare=2..3`, GitHub's compare spelling, which a URL carries unescaped — so a comparison is
  // a link to send and survives a reload (UI Tier C1, J4-F18; dbt Cloud's and GitHub's compare).
  const [compareParam, setCompareParam] = useUrlState('compare');
  const selected = useMemo(() => {
    const byNumber = new Map(versions.map((v) => [String(v.versionNumber), v.id]));
    const ids = compareParam.split('..').map((n) => byNumber.get(n.trim())).filter((id): id is string => !!id);
    return [...new Set(ids)].slice(0, 2);
  }, [compareParam, versions]);
  const setSelected = (next: string[] | ((prev: string[]) => string[])) => {
    const ids = typeof next === 'function' ? next(selected) : next;
    setCompareParam(ids.map((id) => byId.get(id)?.versionNumber).filter((n) => n !== undefined).join('..'));
  };
  const [diff, setDiff] = useState<SchemaDiff | null>(null);
  const [diffError, setDiffError] = useState<string | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  /** Bumped by the compare panel's Retry: a failed diff on a shared `?compare=` link is re-run in place. */
  const [diffAttempt, setDiffAttempt] = useState(0);

  // Promote-with-notes modal.
  const [promoteTarget, setPromoteTarget] = useState<SchemaVersion | null>(null);
  const [promoteNotes, setPromoteNotes] = useState('');
  const [busy, setBusy] = useState(false);
  // Rendered INSIDE the open modal: a failure that lands in the page banner sits behind
  // the modal's dimmed backdrop, so a failed promote used to look like a slow one
  // (redesign brief, versions HIGH #2).
  const [modalError, setModalError] = useState<string | null>(null);

  // Rollback typed-confirmation modal, with what it changes against ACTIVE (J4-F18).
  const [rollbackTarget, setRollbackTarget] = useState<SchemaVersion | null>(null);
  const [rollbackDiff, setRollbackDiff] = useState<SchemaDiff | null>(null);
  const [rollbackDiffError, setRollbackDiffError] = useState<string | null>(null);

  // A promote or rollback the page stopped waiting for (J4-F11, third review of UA2): its modal
  // closes — so its button is not one click from a duplicate — and what a re-read of the list says
  // stays on the page with Check again.
  const [actionCheck, setActionCheck] = useState<{
    action: VersionAction;
    target: SchemaVersion;
    newestBefore: number;
    check: VersionActionCheck | null;
    checking: boolean;
  } | null>(null);

  /** Re-read the list now, joining a re-read already in flight (a promote announces one). */
  const refresh = () => void versionsQuery.refetch({ cancelRefetch: false });

  // The diff always reads older → newer regardless of click order: selecting v5 then v3
  // used to silently present removals as additions (redesign brief, versions MED).
  const [versionA, versionB] = useMemo(() => {
    if (selected.length !== 2) return selected;
    return [...selected].sort(
      (x, y) => (byId.get(x)?.versionNumber ?? 0) - (byId.get(y)?.versionNumber ?? 0),
    );
  }, [selected, byId]);

  // Load the diff whenever exactly two versions are selected.
  useEffect(() => {
    if (selected.length !== 2) {
      // Clears a stale diff from a previous two-selection; the fetch below (when the
      // condition below it doesn't early-return) has no render-time equivalent either.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setDiff(null);
      setDiffError(null);
      return;
    }
    setDiffLoading(true);
    api
      .diffSchemaVersions(versionA, versionB)
      .then((d) => {
        setDiff(d);
        setDiffError(null);
      })
      .catch((err: unknown) => setDiffError(errorMessage(err, 'Failed to compute diff.')))
      .finally(() => setDiffLoading(false));
    // The pair by id, not the array: a re-read of the list rebuilds `selected` without changing it.
  }, [selected.length, versionA, versionB, diffAttempt]);

  // The active schema's classes, so a diff's class names open their pages — read only while a
  // comparison is shown.
  const catalogQuery = useQuery({ ...queries.queryCatalog(projectId ?? ''), enabled: !!projectId && selected.length === 2 });
  const classHref = (iri: string) => {
    const cls = catalogQuery.data?.classes.find((c) => c.iri === iri);
    return cls ? classPath(cls.name) : undefined;
  };

  const active = versions.find((v) => v.status === 'ACTIVE') ?? null;
  // The server's rollback also goes forward, to a version newer than the active one (one a
  // rollback left behind): "roll back" there made people hesitate to get their work back.
  const restores = (v: SchemaVersion) => active !== null && v.versionNumber > active.versionNumber;

  // What a rollback would change, read the way a promote's confirmation reads: ACTIVE → target.
  useEffect(() => {
    if (!rollbackTarget || !active) return;
    let cancelled = false;
    // Clears the previous target's diff before fetching this one's.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRollbackDiff(null);
    setRollbackDiffError(null);
    api.diffSchemaVersions(active.id, rollbackTarget.id)
      .then((d) => { if (!cancelled) setRollbackDiff(d); })
      .catch((err: unknown) => { if (!cancelled) setRollbackDiffError(errorMessage(err, 'Failed to compute diff.')); });
    return () => { cancelled = true; };
  }, [rollbackTarget, active]);

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      if (prev.includes(id)) return prev.filter((x) => x !== id);
      if (prev.length < 2) return [...prev, id];
      // Replace the oldest selection with the new one (keep a sliding pair).
      return [prev[1], id];
    });
  };

  const newestVersionNumber = () => versions.reduce((max, v) => Math.max(max, v.versionNumber), 0);

  // Re-reads the list and says what a timed-out promote or rollback amounts to.
  const checkAction = async (action: VersionAction, target: SchemaVersion, newestBefore: number) => {
    // The previous answer stays while the next is read, so Check again stays mounted (and focused).
    setActionCheck((prev) => ({ action, target, newestBefore, check: prev?.check ?? null, checking: true }));
    const versionsNow = projectId ? await api.listSchemaVersions(projectId).catch(() => null) : null;
    if (versionsNow) setVersions(versionsNow);
    setActionCheck({
      action, target, newestBefore, checking: false,
      check: describeVersionActionTimeout(action, target, newestBefore, versionsNow),
    });
  };

  const doPromote = async () => {
    if (!promoteTarget) return;
    const target = promoteTarget;
    const newestBefore = newestVersionNumber();
    setBusy(true);
    setModalError(null);
    setActionCheck(null);
    try {
      const promoted = await api.promoteDraft(target.id, promoteNotes.trim() || undefined);
      setPromoteTarget(null);
      setPromoteNotes('');
      // The person stays on the history; the outcome region says the version is live.
      setActionCheck({ action: 'promote', target, newestBefore, checking: false,
        check: promotedLive(promoted?.versionNumber ?? target.versionNumber) });
      refresh();
    } catch (err: unknown) {
      if (mayStillBeRunning(err)) {
        setPromoteTarget(null);
        await checkAction('promote', target, newestBefore);
      } else {
        setModalError(errorMessage(err, 'Promote failed.'));
      }
    } finally {
      setBusy(false);
    }
  };

  const doRollback = async () => {
    if (!rollbackTarget) return;
    const target = rollbackTarget;
    const newestBefore = newestVersionNumber();
    setBusy(true);
    setModalError(null);
    setActionCheck(null);
    try {
      await api.rollbackSchemaVersion(target.id);
      setRollbackTarget(null);
      setSelected([]);
      refresh();
    } catch (err: unknown) {
      if (mayStillBeRunning(err)) {
        setRollbackTarget(null);
        await checkAction('rollback', target, newestBefore);
      } else {
        setModalError(errorMessage(err, 'Rollback failed.'));
      }
    } finally {
      setBusy(false);
    }
  };

  const actionTone = actionCheck?.check?.kind === 'landed' ? 'border-success/40 bg-success/5'
    : actionCheck?.check ? 'border-warning/40 bg-warning/5' : 'border-border bg-muted/10';

  return (
    <div className="flex flex-col gap-4 p-4 max-w-6xl mx-auto w-full">
      {/* A promote or rollback the page stopped waiting for: always mounted (LiveStatus), so its
          answer is announced when it arrives; Check again is aria-disabled while it reads. */}
      <div
        data-testid={actionCheck ? 'versions-action-check' : undefined}
        className={actionCheck
          ? `flex flex-wrap items-center gap-x-3 gap-y-2 rounded border px-3 py-2 text-[11px] font-mono text-foreground ${actionTone}`
          : 'sr-only'}
      >
        <LiveStatus testId="versions-action-status" className="flex-1 min-w-0">
          {actionCheck === null ? null
            : actionCheck.check?.message
              ?? `The page stopped waiting for the ${actionCheck.action === 'promote'
                ? `promote of v${actionCheck.target.versionNumber}`
                : `rollback to v${actionCheck.target.versionNumber}`} — checking whether it landed…`}
        </LiveStatus>
        {actionCheck?.action === 'promote' && actionCheck.check?.kind === 'landed' && (
          <Link to="/oql" className="font-semibold underline underline-offset-2 hover:text-primary">Query it in the workbench</Link>
        )}
        {actionCheck?.check && actionCheck.check.kind !== 'landed' && (
          <button
            type="button"
            onClick={() => {
              if (!actionCheck.checking) void checkAction(actionCheck.action, actionCheck.target, actionCheck.newestBefore);
            }}
            aria-disabled={actionCheck.checking || undefined}
            className="inline-flex items-center gap-1.5 h-7 px-3 rounded border border-border font-semibold hover:border-primary hover:text-primary aria-disabled:opacity-50 aria-disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            <RotateCw size={11} className={actionCheck.checking ? 'animate-spin' : ''} aria-hidden="true" />
            {actionCheck.checking ? 'Checking…' : 'Check again'}
          </button>
        )}
        {actionCheck?.check && !actionCheck.checking && (
          <button
            type="button"
            onClick={() => setActionCheck(null)}
            className="h-7 px-3 rounded border border-transparent text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            Dismiss
          </button>
        )}
      </div>

      {/* History table */}
      <div id="tour-versions-history" className="bg-card border border-border rounded overflow-hidden">
        <CmdHeader
          command="Version history"
          info={CONCEPTS.schemaVersion}
          right={
            <span>
              {versions.length} version{versions.length === 1 ? '' : 's'}
              {selected.length > 0 && ` · ${selected.length}/2 selected for diff`}
            </span>
          }
        />
        {/* Version numbers count per project: the note names whose versions these are. */}
        <ReadOnlyNote id="versions-read-only" reason={readOnlyReason && projectName ? `${projectName}: ${readOnlyReason}` : readOnlyReason} className="m-4">
          {projectId && <MembersLink projectId={projectId} projectName={projectName ?? projectId} reason={readOnlyReason} />}
        </ReadOnlyNote>
        {/* A draft the server would refuse to promote keeps its Promote, disabled, pointing at its
            reason here: a disabled button takes no focus, so a title alone would reach nobody on a
            keyboard. A read-only role says it once above instead. */}
        {!readOnlyReason && refusals.map((note) => (
          <p key={note.id} id={note.id} data-testid="version-promote-refusal"
            role="note" className="mx-4 mb-2 rounded-md border border-border bg-muted/20 px-3 py-2 text-xs text-foreground">
            {versionList(note.numbers)}: {note.reason}
          </p>
        ))}
        {error && (
          <div className="m-4 p-3 border border-error/40 bg-error/10 rounded text-[11px] font-mono text-error">
            {error}
          </div>
        )}
        {schemaProject.state !== 'chosen' ? (
          <div className="p-4">
            <SchemaProjectNotice project={schemaProject} testId="versions-no-project" className="text-[11px] font-mono text-muted-foreground" />
          </div>
        ) : loading ? (
          <div className="p-4 text-[11px] font-mono text-muted-foreground">loading…</div>
        ) : versions.length === 0 ? (
          <div className="p-4 text-[11px] font-mono text-muted-foreground">
            No schema versions yet. Compile and promote an integration model to create one.
          </div>
        ) : (
          <Table
            caption="This project’s schema versions"
            className="min-w-[40rem] font-mono"
            columns={VERSION_COLUMNS}
            rows={versions}
            rowKey={(v) => v.id}
            // The pinned actions cell paints the card over the row's tint so nothing scrolls through
            // it; the same tint laid over that fill carries a selected row's colour to its end.
            getRowAttributes={(v) => (selected.includes(v.id)
              ? { className: 'bg-primary/5 [&>td:last-child]:bg-linear-to-r [&>td:last-child]:from-primary/5 [&>td:last-child]:to-primary/5' }
              : {})}
            renderCell={{
              select: (v) => (
                <input
                  type="checkbox"
                  data-row-primary
                  checked={selected.includes(v.id)}
                  onChange={() => toggleSelect(v.id)}
                  className="accent-primary cursor-pointer"
                  title="Select for diff (pick two)"
                  aria-label={`Select v${v.versionNumber} to compare`}
                />
              ),
              version: (v) => {
                // Marker follows diff order, not click order; a single pick has nothing to be
                // older or newer than.
                const marker = selected.length === 2
                  ? ([versionA, versionB].indexOf(v.id) === 0 ? '(older)' : '(newer)')
                  : '(selected)';
                return (
                  <span className="text-foreground font-semibold">
                    v{v.versionNumber}
                    {selected.includes(v.id) && (
                      <span className="ml-1.5 text-[9px] text-primary">
                        {' '}{marker}
                      </span>
                    )}
                  </span>
                );
              },
              status: (v) => <StatusBadge status={v.status} />,
              created: (v) => <span className="text-muted-foreground"><Time at={v.createdAt} /></span>,
              by: (v) => (
                <span className="text-muted-foreground" data-testid={`version-author-${v.versionNumber}`}>{authorOf(v)}</span>
              ),
              promoted: (v) => <span className="text-muted-foreground">{v.promotedAt ? <Time at={v.promotedAt} /> : '—'}</span>,
              notes: (v) => <div className="text-muted-foreground truncate max-w-[200px]">{v.notes || '—'}</div>,
              actions: (v) => (
                <>
                  {active && v.status !== 'ACTIVE' && (
                    <button
                      type="button"
                      data-testid={`version-compare-${v.versionNumber}`}
                      onClick={() => setSelected([active.id, v.id])}
                      aria-label={`Compare v${v.versionNumber} with the active v${active.versionNumber}`}
                      className="mr-2 text-[10px] font-semibold text-muted-foreground hover:text-foreground border border-border rounded px-2 py-1 bg-transparent cursor-pointer transition-colors"
                    >
                      Compare with active
                    </button>
                  )}
                  {v.status === 'DRAFT' && (
                    <button
                      type="button"
                      onClick={() => {
                        setPromoteTarget(v);
                        setPromoteNotes(v.notes ?? '');
                        setModalError(null);
                      }}
                      aria-label={`Promote v${v.versionNumber} (this project)`}
                      {...(readOnlyReason || !promoteRefused(v)
                        ? readOnlyProps(readOnlyReason, 'versions-read-only')
                        : { disabled: true, title: v.promoteRefusal ?? undefined, 'aria-describedby': refusals.find((n) => n.numbers.includes(v.versionNumber))?.id })}
                      className="text-[10px] font-semibold text-success hover:bg-success/10 border border-success/30 hover:border-success/50 rounded px-2 py-1 bg-transparent cursor-pointer transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Promote
                    </button>
                  )}
                  {/* The server says whether it would accept this rollback from this user. */}
                  {v.status === 'HISTORICAL' && v.canRollBack && (
                    <button
                      type="button"
                      onClick={() => {
                        setRollbackTarget(v);
                        setModalError(null);
                      }}
                      aria-label={restores(v) ? `Restore v${v.versionNumber}` : `Roll back to v${v.versionNumber}`}
                      className="text-[10px] font-semibold text-warning hover:bg-warning/10 border border-warning/30 hover:border-warning/50 rounded px-2 py-1 bg-transparent cursor-pointer transition-colors"
                    >
                      {restores(v) ? 'Restore' : 'Rollback'}
                    </button>
                  )}
                </>
              ),
            }}
          />
        )}
      </div>

      {/* Diff panel — the comparison is in the address (`?compare=`), so it is a link. */}
      {selected.length === 2 && (
        <section className="bg-card border border-border rounded overflow-hidden" data-testid="versions-compare"
          aria-label={`Changes v${byId.get(versionA)?.versionNumber} → v${byId.get(versionB)?.versionNumber}`}>
          <CmdHeader
            command={`Changes v${byId.get(versionA)?.versionNumber} → v${byId.get(versionB)?.versionNumber}`}
            right={
              <span className="inline-flex items-center gap-3">
                <span>older → newer</span>
                <button type="button" data-testid="versions-compare-close" onClick={() => setSelected([])}
                  className="text-muted-foreground hover:text-foreground underline underline-offset-2">
                  close
                </button>
              </span>
            }
          />
          <div className="p-4 space-y-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px] font-mono text-muted-foreground" data-testid="versions-compare-sides">
              {[versionA, versionB].map((id) => {
                const v = byId.get(id);
                if (!v) return null;
                return (
                  <React.Fragment key={id}>
                    <dt className="text-foreground font-semibold">v{v.versionNumber}</dt>
                    <dd>
                      {v.status.toLowerCase()} · created {formatDateTime(v.createdAt)} by {authorOf(v)}
                      {v.promotedAt ? ` · promoted ${formatDateTime(v.promotedAt)}` : ''}
                      {v.notes ? ` · “${v.notes}”` : ''}
                    </dd>
                  </React.Fragment>
                );
              })}
            </dl>
            {diffLoading ? (
              <div className="text-[11px] font-mono text-muted-foreground">computing diff…</div>
            ) : diffError ? (
              <ErrorBanner
                title="Couldn’t compute the changes"
                testId="versions-compare-error"
                onRetry={() => setDiffAttempt((n) => n + 1)}
              >
                {diffError}
              </ErrorBanner>
            ) : diff ? (
              <SchemaDiffList diff={diff} classHref={classHref} />
            ) : null}
          </div>
        </section>
      )}

      {/* Promote-with-notes, confirmed against ACTIVE and named as this project's (J4-F1). A model run's
          draft promoted here becomes that model's baseline (J4-F2, server-side delegation). */}
      {promoteTarget && (
        <PromoteConfirmDialog
          open
          projectId={projectId ?? ''}
          draft={{ id: promoteTarget.id, versionNumber: promoteTarget.versionNumber }}
          busy={busy}
          error={modalError}
          onConfirm={() => void doPromote()}
          onCancel={() => setPromoteTarget(null)}
          notes={promoteNotes}
          onNotesChange={setPromoteNotes}
        />
      )}

      {/* Rollback: typed confirmation, the diff against ACTIVE, and what it does NOT roll back (J4-F18). */}
      {rollbackTarget && (
        <ConfirmDialog
          open
          title={`${restores(rollbackTarget) ? 'Restore' : 'Roll back to'} v${rollbackTarget.versionNumber} (this project)?`}
          confirmLabel={restores(rollbackTarget) ? 'Restore' : 'Roll back'}
          testId="version-rollback"
          typeToConfirm={String(rollbackTarget.versionNumber)}
          busy={busy}
          error={modalError}
          onConfirm={() => void doRollback()}
          onCancel={() => setRollbackTarget(null)}
          consequences={rollbackConsequences(rollbackTarget.versionNumber, active ? active.versionNumber : null, restores(rollbackTarget))}
        >
          <div className="max-h-[30vh] overflow-y-auto rounded border border-border bg-muted/10 p-3">
            {!active ? (
              <div className="text-[11px] font-mono text-muted-foreground">No schema is active; nothing to compare against.</div>
            ) : rollbackDiffError ? (
              <div className="text-[11.5px] text-warning">The comparison with the active schema could not be computed ({rollbackDiffError}).</div>
            ) : !rollbackDiff ? (
              <div className="text-[11px] font-mono text-muted-foreground" role="status">Comparing with the active schema…</div>
            ) : (
              <SchemaDiffList
                diff={rollbackDiff}
                testId="version-rollback-diff"
                removedNote="Queries, virtual products and enforced constraints over these classes stop working."
              />
            )}
          </div>
        </ConfirmDialog>
      )}
    </div>
  );
};
