import { useEffect, useState } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand';
import { api } from '@/services/api';
import type { CatalogClass, Job, ModelConstraint } from '@/services/types';
import type { ConfirmRequest } from '@/lib/confirm';
import { errorMessage } from '@/lib/errors';
import { constraintEnforceConsequences, constraintToggleToast } from '@/lib/impactCopy';
import { CONSTRAINT_IMPACT_WORDING, constraintImpactReport } from '@/lib/constraintImpact';
import type { ModelSessionState, Notify } from './modelSession';
import type { AggregatedDataset } from './types';
import { without } from '@/lib/records';

/**
 * The dataset page's Constraints tab: the constraint being typed, add / enforce / delete, and
 * constraint discovery, for the dataset the page has open. Returns what `DatasetConstraintsTab`
 * takes besides the model the session reads.
 */
export function useDatasetConstraints({ dataset, session, confirm, notify, datasetClasses }: {
  dataset: AggregatedDataset | null;
  session: StoreApi<ModelSessionState>;
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** Stable: the toast the page shows. */
  notify: Notify;
  datasetClasses: CatalogClass[];
}) {
  const selectedConstraintClass = useStore(session, (s) => s.selectedConstraintClass);
  const [constraintExpr, setConstraintExpr] = useState<string>('');
  const [savingConstraint, setSavingConstraint] = useState(false);
  // Constraint discovery (Phase 3B): LIMA runs on the job substrate like compile, so these only
  // track submitted jobs — `handleDiscoverJobDone` below reloads the model when one lands. Keyed
  // by classIri, same precedent as the dataset page's `bootstrapJobs` (keyed by datasetId):
  // discovery is a per-class action, so switching the class dropdown mid-job must not show class
  // A's card, disabled button, or completion toast while class B is the one on screen.
  const [discoveringClasses, setDiscoveringClasses] = useState<Record<string, boolean>>({});
  const [discoverJobs, setDiscoverJobs] = useState<Record<string, string>>({});
  // V43: classIri → the server's own sentence about the last discovery run on that class, kept
  // only when the run persisted nothing. Discovery over a real dependency can complete having
  // found something genuine that this product cannot yet express as a single-row constraint, and
  // a toast that has already faded is not an answer to "I clicked discover and nothing appeared".
  const [discoveryNotes, setDiscoveryNotes] = useState<Record<string, string>>({});

  // A different dataset (or the panel closing) invalidates any in-flight discovery UI carried
  // over from the last one — the same hard reset on a dataset change as the page's wrapper
  // preview, not a class-by-class merge (a classIri shared by two datasets that both contribute
  // to it is an edge case not worth tracking through a context switch this size).
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDiscoveringClasses({});
    setDiscoverJobs({});
  }, [dataset]);

  // ── model constraints (M6) ─────────────────────────────────────────────────
  const handleAddConstraint = async () => {
    if (!dataset || !selectedConstraintClass || !constraintExpr.trim()) return;
    setSavingConstraint(true);
    try {
      await api.addConstraint(dataset.projectId, {
        classIri: selectedConstraintClass,
        expression: constraintExpr.trim(),
      });
      setConstraintExpr('');
      notify('Constraint added (unenforced).', 'success');
      await session.getState().load(dataset);
    } catch (err: unknown) {
      // The server validates the expression against the class's columns via DuckDB and
      // returns the parse error as the RFC-7807 detail — surface it verbatim.
      notify(errorMessage(err, 'Invalid constraint expression.'), 'error');
    } finally {
      setSavingConstraint(false);
    }
  };

  const handleToggleConstraintEnforced = async (c: ModelConstraint) => {
    if (!dataset) return;
    const className = session.getState().datasetClasses.find((k) => k.iri === c.classIri)?.name ?? null;
    if (!c.enforced) {
      // J4-F4: a rule enforced "to try it" emptied a class for every user on the next query.
      // Enforcing now asks first, with the rows that break the rule and the rows a NULL leaves
      // undecided (both set aside in the quarantine view), counted over the class as the active
      // schema serves it.
      const ok = await confirm({
        title: 'Enforce this constraint?',
        confirmLabel: 'Enforce constraint',
        testId: 'constraint-enforce',
        // Constructive by default; the count raises it to danger when the rule would empty the class.
        tone: 'default',
        body: <code className="font-mono text-[12px] break-all">{c.expression}</code>,
        consequences: constraintEnforceConsequences(className),
        impact: async () => constraintImpactReport(await api.constraintImpact(dataset.projectId, c.classIri, c.expression, c.id), className),
        impactWording: CONSTRAINT_IMPACT_WORDING,
      });
      if (!ok) return;
    }
    try {
      await api.patchConstraint(dataset.projectId, c.id, !c.enforced);
      // J4-F4: enforcement is read per query, so the toast says "next query", never "recompile".
      notify(constraintToggleToast(!c.enforced, className), 'success');
      await session.getState().load(dataset);
    } catch (err: unknown) {
      notify(errorMessage(err, 'Failed to update constraint.'), 'error');
    }
  };

  const handleDeleteConstraint = async (c: ModelConstraint) => {
    if (!dataset) return;
    // J8-F14 "add the missing": a delete with no confirmation at all. An enforced constraint's
    // delete changes query answers from the next query on (CONSTRAINT_ENFORCE_EFFECT's facts).
    const ok = await confirm({
      title: 'Delete this constraint?',
      confirmLabel: 'Delete constraint',
      testId: 'constraint-delete',
      body: <code className="font-mono text-[12px] break-all">{c.expression}</code>,
      consequences: [
        c.enforced
          ? 'It is enforced: from the next query on, the rows it kept out come back — in OQL, the JDBC graph schema and VIRTUAL products; MATERIALIZED products at their next refresh.'
          : 'It is not enforced, so no query answer changes.',
        'It cannot be restored; adding the same expression again makes a new, unenforced constraint.',
      ],
    });
    if (!ok) return;
    try {
      await api.deleteConstraint(dataset.projectId, c.id);
      await session.getState().load(dataset);
    } catch (err: unknown) {
      notify(errorMessage(err, 'Failed to delete constraint.'), 'error');
    }
  };

  // ── constraint discovery (Phase 3B) ─────────────────────────────────────────
  // LIMA samples the class's rows, so this runs on the job substrate exactly like
  // compile: submit, watch the returned job (the tab's <JobCard>), reload on success.
  // There is no separate accept step — a survivor lands unenforced and is enforced
  // through handleToggleConstraintEnforced above, same as a manual constraint.
  //
  // Both maps are keyed by classIri (the tab always passes its own resolved `selCls.iri`, never
  // the session's `selectedConstraintClass`, which can briefly lag it) so that switching the class
  // dropdown while a job is in flight can never misattribute its card, disabled button, or
  // completion toast to whichever class happens to be on screen when it finishes.
  const handleDiscoverConstraints = async (classIri: string) => {
    if (!dataset) return;
    setDiscoveringClasses(prev => ({ ...prev, [classIri]: true }));
    // Clear the previous run's note up front: it describes a run that is now being replaced.
    setDiscoveryNotes(prev => without(prev, classIri));
    try {
      const { jobId } = await api.discoverConstraints(dataset.projectId, {
        datasetId: dataset.id,
        classIri,
      });
      setDiscoverJobs(prev => ({ ...prev, [classIri]: jobId }));
    } catch (err: unknown) {
      notify(errorMessage(err, 'Failed to start constraint discovery.'), 'error');
      setDiscoveringClasses(prev => without(prev, classIri));
    }
  };

  const handleDiscoverJobDone = (classIri: string, job: Job) => {
    setDiscoveringClasses(prev => without(prev, classIri));
    setDiscoverJobs(prev => without(prev, classIri));
    // Named so the toast is unambiguous even if the user has since switched to another class.
    const className = datasetClasses.find(c => c.iri === classIri)?.name ?? classIri;
    if (job.status === 'SUCCEEDED') {
      // V43: the server phrases the outcome, because "complete — review candidates below" was a
      // lie whenever nothing was persisted, and the honest wording depends on WHY nothing was
      // (found nothing at all, versus found row-PAIR dependencies that cannot be expressed as a
      // constraint on one row). `summary` is built in IntegrationModelService.discoverySummary,
      // which also leads with the degraded reason when there is one.
      const summary = job.result?.summary;
      const persisted = Number(job.result?.persisted ?? '0');
      // A discovery that could not run — the lake down, the wrapper broken, LIMA crashing — still
      // SUCCEEDS with zero candidates, because one awkward class must not fail the whole request
      // (ConstraintDiscoveryOperator.discoverOverWrapperOutput). That outage was once
      // indistinguishable here from a class that genuinely has no constraints. It is the one case
      // that gets the error toast: an empty-but-honest run is still a completed job, and there is
      // no third toast kind to introduce for it — its honesty is in the sentence, and (because a
      // toast fades in four seconds while "why is the list still empty?" does not) in the note
      // pinned to the tab below.
      const degraded = job.result?.degraded === 'true';
      notify(
        summary
          ? `${className}: ${summary}`
          : degraded
            ? `Constraint discovery for ${className} could not complete — ${job.result?.reason ?? 'no reason reported'}.`
            : `Constraint discovery complete for ${className}.`,
        degraded ? 'error' : 'success',
      );
      if (summary && persisted === 0) {
        setDiscoveryNotes(prev => ({ ...prev, [classIri]: summary }));
      }
      void session.getState().reload();
    } else {
      // FAILED or CANCELLED — nothing was persisted worth reloading for.
      notify(job.errorMessage ?? `Constraint discovery for ${className} did not complete.`, 'error');
    }
  };

  return {
    constraintExpr,
    setConstraintExpr,
    savingConstraint,
    onAddConstraint: () => void handleAddConstraint(),
    onToggleEnforced: handleToggleConstraintEnforced,
    onDeleteConstraint: handleDeleteConstraint,
    discoveringClasses,
    discoverJobs,
    discoveryNotes,
    onDiscoverConstraints: (classIri: string) => void handleDiscoverConstraints(classIri),
    onDiscoverJobDone: handleDiscoverJobDone,
  };
}
