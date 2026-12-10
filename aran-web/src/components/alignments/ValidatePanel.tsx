import React from 'react';
import { AlertCircle, CheckCircle, RefreshCw, ShieldCheck } from 'lucide-react';
import type { DeferredAlignment, ModelValidation } from '@/services/types';
import { localName } from '@/lib/iri';
import { sourceClassName } from '@/lib/deferrals';
import { datasetIdOf } from '@/lib/reviewQueue';
import { compileFailureFromCheck, type CompileFailureNames } from '@/lib/compileFailure';
import { CompileFailureCard } from './CompileFailureCard';

/**
 * "Check" — what a rebuild would produce now, before anything is compiled (UI audit J4-P5, J4-F8;
 * Lakeflow's Validate, dbt compile). The server runs the integration a rebuild would run and writes
 * nothing: the integrated classes with the names OQL will use and the sources under each, and every
 * accepted alignment the compile would defer, with the integrator's reason — "Unused alignments
 * (2)" used to be all a compile said. Where a class alignment would unblock one, it is offered.
 */
export type ValidationState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; result: ModelValidation; checkedAt: string }
  | { status: 'error'; message: string };

interface ValidatePanelProps {
  state: ValidationState;
  onCheck: () => void;
  datasetName: (id: string) => string;
  /** The project's datasets and the model's alignments, to name what a refusal's ids point at. */
  failureNames?: CompileFailureNames;
  /** Offer the class alignment that would unblock a deferred one. */
  onAlignClasses?: (classA: string, classB: string) => void;
  classAlignmentRefusal?: (classA: string, classB: string) => string | null;
  /** A compile is running: the check describes what it is building, so it waits. */
  disabled?: boolean;
}

export const DeferredList: React.FC<{
  deferred: DeferredAlignment[];
  datasetName: (id: string) => string;
  onAlignClasses?: (classA: string, classB: string) => void;
  /** Why the Add would refuse that class alignment, or null: a refused one is not offered. */
  classAlignmentRefusal?: (classA: string, classB: string) => string | null;
  testId: string;
}> = ({ deferred, datasetName, onAlignClasses, classAlignmentRefusal, testId }) => (
  <ul data-testid={testId} className="flex flex-col gap-2">
    {deferred.map((d, i) => (
      <li key={`${d.mappingId ?? i}-${d.iriA}`} className="text-[11px] leading-relaxed">
        <div className="font-mono">
          <span className="text-[9px] uppercase font-bold bg-warning/10 text-warning border border-warning/20 px-1 py-0.5 rounded mr-1.5">{d.type}</span>
          <span className="select-text" title={`${d.iriA} ↔ ${d.iriB}`}>
            {sourceClassName(d.iriA, datasetName)} ↔ {sourceClassName(d.iriB, datasetName)}
          </span>
        </div>
        <div className="text-muted-foreground pl-1 mt-0.5">{d.reason}</div>
        {d.classA && d.classB && onAlignClasses && (() => {
          // The Align stage pairs two different source datasets, one per side: the fix is offered
          // only when it can pick both classes there (C2 review) — never a button that does nothing.
          const a = datasetIdOf(d.classA);
          const b = datasetIdOf(d.classB);
          const refusal = a && b && a !== b ? classAlignmentRefusal?.(d.classA, d.classB) ?? null : null;
          if (refusal) {
            return (
              <div data-testid={`${testId}-refused-${i}`} className="mt-1 text-[10.5px] text-muted-foreground pl-1">{refusal}</div>
            );
          }
          if (a && b && a !== b) {
            return (
              <button
                type="button"
                data-testid={`${testId}-fix-${i}`}
                onClick={() => onAlignClasses(d.classA!, d.classB!)}
                className="mt-1 h-7 px-2.5 rounded border border-primary/40 bg-primary/10 text-primary text-[11px] font-semibold hover:bg-primary/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Align {localName(d.classA)} with {localName(d.classB)}…
              </button>
            );
          }
          if (a && a === b) {
            return (
              <div data-testid={`${testId}-same-source-${i}`} className="mt-1 text-[10.5px] text-muted-foreground pl-1">
                {localName(d.classA)} and {localName(d.classB)} both come from {datasetName(a)}; the Align stage pairs two
                different datasets, so they cannot be aligned there.
              </div>
            );
          }
          return null;
        })()}
      </li>
    ))}
  </ul>
);

export const ValidatePanel: React.FC<ValidatePanelProps> = ({ state, onCheck, datasetName, failureNames, onAlignClasses, classAlignmentRefusal, disabled = false }) => (
  <section aria-labelledby="align-validate-title" data-testid="align-validate-panel" className="bg-card border border-border rounded-lg p-4 flex flex-col gap-3">
    <div className="flex items-center justify-between gap-2">
      <h3 id="align-validate-title" className="flex items-center gap-2 text-[12.5px] font-semibold text-foreground">
        <ShieldCheck size={14} className="text-primary" aria-hidden="true" />
        Check — what a rebuild would produce now
      </h3>
      <button
        type="button"
        data-testid="align-validate"
        onClick={onCheck}
        disabled={disabled || state.status === 'loading'}
        className="h-7 px-2.5 rounded border border-border text-[11px] hover:border-primary hover:text-primary disabled:opacity-50 inline-flex items-center gap-1.5 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        <RefreshCw size={11} className={state.status === 'loading' ? 'animate-spin' : ''} aria-hidden="true" />
        {state.status === 'loading' ? 'Checking…' : state.status === 'idle' ? 'Check' : 'Check again'}
      </button>
    </div>
    <div aria-live="polite" data-testid="align-validate-result" data-state={state.status === 'ready' ? state.result.status : state.status}>
      {disabled && state.status !== 'loading' && (
        <p data-testid="align-validate-waiting" className="text-[11.5px] text-muted-foreground">
          A compile is running — the check waits for it, then describes the model as it stands.
        </p>
      )}
      {state.status === 'idle' && !disabled && (
        <p className="text-[11.5px] text-muted-foreground">Reads every enrolled source’s schema and runs the integration without writing a draft.</p>
      )}
      {state.status === 'loading' && <p className="text-[11.5px] text-muted-foreground">Running the integration over the enrolled schemas…</p>}
      {state.status === 'error' && (
        <p role="alert" className="text-[11.5px] text-error flex items-start gap-1.5">
          <AlertCircle size={12} className="shrink-0 mt-0.5" aria-hidden="true" /> The check could not run: {state.message}
        </p>
      )}
      {state.status === 'ready' && state.result.status === 'empty' && (
        <p className="text-[11.5px] text-muted-foreground">{state.result.message ?? 'No source is enrolled yet.'} Enroll one in the Enroll stage.</p>
      )}
      {state.status === 'ready' && state.result.status === 'invalid' && (
        <CompileFailureCard failure={compileFailureFromCheck(state.result)} names={failureNames} testId="align-validate-error"
          lead={`A rebuild would fail${state.result.errorCode ? ` (${state.result.errorCode})` : ''}: `}
          className="text-[11.5px] gap-1.5" />
      )}
      {state.status === 'ready' && state.result.status === 'ok' && (
        <div className="flex flex-col gap-3">
          <div>
            <div className="text-[11px] font-semibold text-foreground mb-1 flex items-center gap-1.5">
              <CheckCircle size={12} className="text-success" aria-hidden="true" />
              {state.result.integratedClasses.length} integrated class{state.result.integratedClasses.length === 1 ? '' : 'es'},
              {' '}{state.result.appliedMappingIds.length} alignment{state.result.appliedMappingIds.length === 1 ? '' : 's'} applied
            </div>
            {state.result.integratedClasses.length > 0 && (
              <ul data-testid="align-validate-classes" className="flex flex-col gap-0.5 text-[11px] font-mono">
                {state.result.integratedClasses.map((c) => (
                  <li key={c.iri}>
                    <code className="font-semibold text-foreground select-text" title={c.iri}>{c.name}</code>
                    <span className="text-muted-foreground"> ← {c.sourceClasses.map((s) => sourceClassName(s, datasetName)).join(', ') || 'no source class'}</span>
                  </li>
                ))}
              </ul>
            )}
            {/* Every class without an alignment's label is auto-promoted under this name, which
                queries must spell: say where it comes from, and how to choose another. */}
            {state.result.integratedClasses.some((c) => c.name.startsWith('Int_')) && (
              <p className="mt-1 text-[10.5px] text-muted-foreground">
                A class no alignment names is called Int_ plus its source class. Align it with a label to choose the name.
              </p>
            )}
          </div>
          {state.result.deferred.length > 0 ? (
            <div>
              <div className="text-[11px] font-semibold text-warning mb-1 flex items-center gap-1.5">
                <AlertCircle size={12} aria-hidden="true" /> {state.result.deferred.length} would be deferred — left out of the schema
              </div>
              <DeferredList deferred={state.result.deferred} datasetName={datasetName} onAlignClasses={onAlignClasses}
                classAlignmentRefusal={classAlignmentRefusal} testId="align-validate-deferred" />
            </div>
          ) : (
            <p className="text-[11px] text-success">Every accepted alignment would apply.</p>
          )}
          <p className="text-[10px] text-muted-foreground">Checked {state.checkedAt}. Wrappers, profiles and data are not read by the check; the compile reads them.</p>
        </div>
      )}
    </div>
  </section>
);
