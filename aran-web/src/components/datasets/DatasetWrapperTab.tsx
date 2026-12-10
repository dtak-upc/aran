import React from 'react';
import { Loader2, Network, RotateCw } from 'lucide-react';
import { InfoTip } from '@/components/InfoTip';
import { ErrorNotice } from '@/components/ErrorNotice';
import { LiveStatus } from '@/components/LiveStatus';
import { CONCEPTS } from '@/lib/concepts';
import type { WrapperSaveCheck } from '@/lib/wrapperSaveCheck';
import type { EnrolCheck } from '@/lib/enrolCheck';
import type { DatasetPreview, ModelSource, WrapperCheck } from '@/services/types';
import { readOnlyProps } from '@/lib/projectAccess';
import { DATASET_READ_ONLY_NOTE } from './types';
import { StepLink } from './DatasetReachLine';
import { ALIGN_COMPILE } from '@/lib/datasetReach';
import { localName } from '@/lib/iri';

/**
 * What Validate found for the text on screen (UI Tier C1, J4-F13: "Validate & Preview" showed
 * rows, then Save refused the same text). `check` is Save's own checks run dry; the preview's rows
 * travel separately, as `wrapperPreviewData`.
 */
export interface WrapperValidation {
  check: WrapperCheck | null;
  checkError: string | null;
  previewError: string | null;
  /** The check has not answered yet (review of C1): it runs a full verify, the rows do not wait for it. */
  checking?: boolean;
  /** The preview's rows have not answered yet. */
  previewing?: boolean;
  /** What the check reads: every row of the lake copy, or — a dataset read live — the source table. */
  checkReads?: 'copy' | 'source';
}

/** What Validate found for one selection (dataset + class) and the text it ran on. */
export interface WrapperPreviewState {
  selection: string;
  sql: string;
  data: DatasetPreview | null;
  validation: WrapperValidation;
}

interface DatasetWrapperTabProps {
  /** The dataset's project: a saved wrapper's link to the rebuild makes it the working one. */
  projectId?: string;
  /**
   * Why the caller may not enrol or save (a viewer's sentence); null when they may. Validate &
   * Preview writes nothing, so it stays on: a viewer may try a wrapper they cannot save.
   */
  readOnlyReason?: string | null;
  modelLoading: boolean;
  /** The model could not be read: say so, never "enrol this dataset" (J8-F2) — enrolling on that
   *  premise is a write made on a guess. */
  modelError?: unknown;
  onRetryModel?: () => void;
  modelSources: ModelSource[];
  onEnrollDataset: () => void;
  /** An enrol is in flight: its button is off, so a slow seed is not enrolled twice. */
  enrolling?: boolean;
  /** An enrol the page stopped waiting for that a re-read has not seen land: a note that stays,
   *  with Check again, rather than a toast after which Enroll is clickable again. */
  enrolCheck?: EnrolCheck | null;
  checkingEnrol?: boolean;
  onCheckEnrol?: () => void;
  /** A save is in flight (J4-F11): Save is off and says so. The save verifies the wrapper against
   *  its source before it answers, and a second click would start a second verify. */
  savingWrapper?: boolean;
  /** What a save the page stopped waiting for amounts to, from a re-read of the model. */
  saveCheck?: WrapperSaveCheck | null;
  checkingSave?: boolean;
  onCheckSave?: () => void;
  selectedWrapperClass: string | null;
  setSelectedWrapperClass: (classIri: string) => void;
  wrapperText: string;
  /** False until `wrapperText` holds the selected class's stored wrapper. Until then the editor is
   *  read-only and Save/Preview are off: typed text would be overwritten by the seed, and a
   *  preview or save would send the previous selection's SQL (J8-F13). Defaults to true. */
  wrapperSeeded?: boolean;
  setWrapperText: (sql: string) => void;
  wrapperPreviewLoading: boolean;
  wrapperPreviewData: DatasetPreview | null;
  onPreviewWrapper: () => void;
  onSaveWrapper: () => void;
  /** What Validate found, while the editor still holds the text it validated. */
  wrapperValidation?: WrapperValidation | null;
  /** The last save the server refused, while the editor still holds the text it refused — pinned
   *  here rather than left to a toast (J4-F13). */
  saveRefusal?: string | null;
  /** Why there are no rows to preview — a dataset read live has no copy — so Validate only checks. */
  previewUnavailable?: string | null;
  /** Display names of the integrated classes this dataset feeds that have an enforced denial
   *  constraint right now (`CatalogClass.enforcedConstraintCount > 0`). The planner never
   *  expands such a class, whatever its wrapper's verdict (J4-F12). */
  enforcedConstraintClasses?: string[];
}

/** Why a verified wrapper can still run as written: the planner's own refusals
 *  (`WrapperExpansion.pushExpandedMember`), which verify-wrapper does not mirror (WRAPPER_VERIFY-9). */
function expansionScope(enforcedConstraintClasses: string[]): string {
  const now = enforcedConstraintClasses.length > 0
    ? `${enforcedConstraintClasses.join(', ')} ${enforcedConstraintClasses.length === 1 ? 'has' : 'have'} an enforced denial constraint, so queries run this wrapper as written. `
    : '';
  return `${now}Verified means the SQL round-trips; queries still run it as written while its class has an enforced denial constraint or a DECIMAL or TIMESTAMP column.`;
}

/** A preview column named by an IRI (a property alias), not by a plain column name. */
const isIri = (header: string) => /^[a-z][a-z0-9+.-]*:\/\//i.test(header) || header.startsWith('urn:');

/** Longest reason text shown inline on the badge before truncating; the full text always still
 *  reaches the user via the `title` tooltip. `expansionReason` can run up to 512 chars
 *  server-side (the width of `model_source.expansion_reason`, V30), far too long for a one-line
 *  chip. */
const REASON_PREVIEW_LENGTH = 80;

const VERIFY_UNAVAILABLE = 'verify unavailable';
const NOT_IN_ACTIVE_SCHEMA = 'verify unavailable: no source view found';

/** A wrapper whose round-trip check has not run: no verdict at all (seeded, never verified — see
 *  `ModelSource`'s javadoc), or a "verify unavailable" reason. Such a verdict says nothing about the
 *  SQL, so the badge and Validate's line must not call it Opaque. `cause` is null when the check
 *  could not run because the dataset is not in the active schema yet (every dataset right after
 *  enrolment); otherwise it is the server's own words after the prefix (the lake or the source was
 *  unreachable, an engine error), which used to be on the badge and must not be lost. Null when the
 *  check did run. One predicate for both, or the badge and the line beside it disagree. */
function wrapperNotChecked(
  status: ModelSource['expansionStatus'],
  reason: ModelSource['expansionReason'],
): { cause: string | null } | null {
  if (status === 'EXPANDED') return null;
  if (!reason || reason.startsWith(NOT_IN_ACTIVE_SCHEMA)) return { cause: null };
  if (reason.startsWith(VERIFY_UNAVAILABLE)) {
    return { cause: reason.slice(VERIFY_UNAVAILABLE.length).replace(/^:\s*/, '') || null };
  }
  return null;
}

/** Maps a model-source's compile-time verify-wrapper verdict (Phase 3A) to badge copy. An
 *  unchecked wrapper (`wrapperNotChecked`) is neutral: in warning colour, with the dataset id the
 *  server's reason carries, it read as an error on every new wrapper. Queries run the wrapper as
 *  written either way, as they do for an opaque one. */
function wrapperExpansionBadge(
  status: ModelSource['expansionStatus'],
  reason: ModelSource['expansionReason'],
): { text: string; title?: string; tone: 'expanded' | 'opaque' | 'unchecked' } {
  if (status === 'EXPANDED') {
    return { text: 'Optimizable — verified round-trip', tone: 'expanded' };
  }
  const unchecked = wrapperNotChecked(status, reason);
  if (unchecked) {
    return {
      text: 'Not checked yet',
      title: unchecked.cause
        ? `The check could not run: ${unchecked.cause}. It is retried at the next rebuild.`
        : 'Checked at the next rebuild, once this dataset is in the active schema.',
      tone: 'unchecked',
    };
  }
  const opaqueReason = reason ?? '';
  const preview = opaqueReason.length > REASON_PREVIEW_LENGTH
    ? `${opaqueReason.slice(0, REASON_PREVIEW_LENGTH)}…`
    : opaqueReason;
  return { text: `Opaque — ${preview}`, title: opaqueReason, tone: 'opaque' };
}

/** SQL Wrapper tab: an editable wrapper-SQL textarea for the selected enrolled
 *  class, plus a validate-and-preview results table. */
export const DatasetWrapperTab: React.FC<DatasetWrapperTabProps> = (props) => {
  const {
    enrolling = false,
    enrolCheck = null,
    checkingEnrol = false,
    onCheckEnrol,
    savingWrapper = false,
    saveCheck = null,
    checkingSave = false,
    onCheckSave,
    projectId,
  } = props;
  // One live region for what a save or an enrol amounts to, mounted above every branch of the
  // tab: a status that arrives already holding its text is often not announced (BlockedReason's
  // rule), and a save the page stopped waiting for must still be answered when the model itself
  // could not be read — the error branch used to replace it (third review of UA2). "Check again"
  // sits beside the region, not inside it, so the announcement is the sentence, not a button's name.
  const note: {
    tone: 'working' | 'saved' | 'unsettled';
    content: React.ReactNode;
    recheck?: { checking: boolean; run: () => void };
  } | null = savingWrapper
    ? {
      tone: 'working',
      content: (
        <span data-testid="dataset-wrapper-saving">
          Saving verifies the wrapper against its data first — on a table read live, against the
          source itself — so this can take a while.
        </span>
      ),
    }
    : saveCheck
      ? {
        tone: saveCheck.kind === 'saved' ? 'saved' : 'unsettled',
        content: <span data-testid="dataset-wrapper-save-check" data-kind={saveCheck.kind}>{saveCheck.message}</span>,
        recheck: saveCheck.kind !== 'saved' && onCheckSave ? { checking: checkingSave, run: onCheckSave } : undefined,
      }
      : enrolCheck
        ? {
          tone: 'unsettled',
          content: <span data-testid="dataset-enrol-check" data-kind={enrolCheck.kind}>{enrolCheck.message}</span>,
          recheck: onCheckEnrol ? { checking: checkingEnrol, run: onCheckEnrol } : undefined,
        }
        : null;

  return (
    <div className="flex-1 flex flex-col min-h-0">
      <div
        data-testid="dataset-wrapper-status-row"
        className={note === null ? 'shrink-0' : `flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2 mx-6 mt-4 text-[11px] text-foreground shrink-0 ${
          note.tone === 'saved' ? 'border-success/40 bg-success/5'
            : note.tone === 'unsettled' ? 'border-warning/40 bg-warning/5'
              : 'border-border bg-muted/10'
        }`}
      >
        <LiveStatus id="dataset-wrapper-status" testId="dataset-wrapper-status" className="flex-1 min-w-0">
          {note?.content ?? null}
        </LiveStatus>
        {/* Beside the region, as Check again is: the announcement is the sentence, not a link's name. */}
        {note?.tone === 'saved' && projectId && (
          <StepLink
            link={{ label: 'Rebuild the schema', to: ALIGN_COMPILE, projectId }}
            testId="dataset-wrapper-rebuild-link"
          />
        )}
        {note?.recheck && (
          <button
            type="button"
            data-testid="dataset-wrapper-check-again"
            onClick={() => { if (!note.recheck?.checking) note.recheck?.run(); }}
            aria-disabled={note.recheck.checking || undefined}
            className="inline-flex items-center gap-1.5 h-7 px-3 rounded-md border border-border font-semibold hover:border-primary hover:text-primary aria-disabled:opacity-50 aria-disabled:cursor-not-allowed focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
          >
            <RotateCw size={11} className={note.recheck.checking ? 'animate-spin' : ''} aria-hidden="true" />
            {note.recheck.checking ? 'Checking…' : 'Check again'}
          </button>
        )}
      </div>
      <WrapperTabBody
        {...props}
        busySaving={savingWrapper || checkingSave}
        busyEnrolling={enrolling || checkingEnrol}
        describedBy={note === null ? undefined : 'dataset-wrapper-status'}
      />
    </div>
  );
};

/** The tab's branches — loading, a model that could not be read, not enrolled, the editor — below
 *  its status region, which none of them replaces. */
const WrapperTabBody: React.FC<DatasetWrapperTabProps & {
  /** A save or its check is in flight: Save is aria-disabled, not disabled, so it keeps focus. */
  busySaving: boolean;
  busyEnrolling: boolean;
  /** The status region's id while it says something, for the buttons it concerns. */
  describedBy?: string;
}> = ({
  modelLoading,
  modelError = null,
  onRetryModel,
  modelSources,
  onEnrollDataset,
  enrolling = false,
  savingWrapper = false,
  selectedWrapperClass,
  setSelectedWrapperClass,
  wrapperText,
  wrapperSeeded = true,
  setWrapperText,
  wrapperPreviewLoading,
  wrapperPreviewData,
  onPreviewWrapper,
  onSaveWrapper,
  wrapperValidation = null,
  saveRefusal = null,
  previewUnavailable = null,
  enforcedConstraintClasses = [],
  busySaving,
  busyEnrolling,
  describedBy,
  readOnlyReason = null,
}) => {
  if (modelLoading) {
    return (
      <div className="flex-1 flex items-center justify-center text-muted-foreground text-xs font-mono gap-2">
        <Loader2 size={14} className="animate-spin" /> Loading integration model…
      </div>
    );
  }

  if (modelError) {
    return (
      <div className="flex-1 flex items-center justify-center p-6">
        <ErrorNotice
          title="Couldn't load the integration model"
          error={modelError}
          onRetry={onRetryModel}
          testId="dataset-wrapper-model-error"
        />
      </div>
    );
  }

  if (modelSources.length === 0) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-12 text-center text-xs text-muted-foreground gap-4 font-mono">
        <Network size={28} className="text-primary opacity-60" />
        <div className="max-w-md leading-relaxed">
          Enroll this dataset in the integration model to edit wrappers.
        </div>
        {/* aria-disabled, not disabled, while in flight: a disabled button drops keyboard focus to
            <body> the moment it is pressed. */}
        <button
          type="button"
          data-testid="dataset-enrol"
          onClick={() => { if (!busyEnrolling) onEnrollDataset(); }}
          aria-disabled={busyEnrolling || undefined}
          aria-busy={enrolling || undefined}
          aria-describedby={describedBy}
          {...readOnlyProps(readOnlyReason, DATASET_READ_ONLY_NOTE)}
          className="px-3 py-1.5 text-xs bg-primary text-primary-foreground font-medium rounded hover:bg-primary/90 inline-flex items-center gap-2 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
        >
          {enrolling && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
          {enrolling ? 'Enrolling…' : 'Enroll in model'}
        </button>
      </div>
    );
  }

  const selectedSource = modelSources.find(s => s.classIri === selectedWrapperClass);
  const badge = wrapperExpansionBadge(selectedSource?.expansionStatus, selectedSource?.expansionReason);
  // Unsaved = the editor differs from what the model holds. Switching class re-seeds the editor
  // from the model (the model session's `seeded()`), so the picker waits while this is true.
  const savedText = selectedSource?.wrapperSql ?? '';
  const dirty = selectedSource !== undefined && wrapperText !== savedText;

  return (
    <div className="flex-1 flex flex-col p-6 min-h-0 overflow-hidden gap-4">
      <div className="flex items-center justify-between border-b border-border/30 pb-2 shrink-0 gap-3 flex-wrap">
        <div className="flex items-center gap-2 min-w-0">
          <h3 className="text-sm font-semibold tracking-tight shrink-0 inline-flex items-center gap-1.5">
            Wrapper
            <InfoTip text={CONCEPTS.wrapper} label="wrappers" />
          </h3>
          <select
            data-testid="dataset-wrapper-class-select"
            aria-label="Source class"
            value={selectedWrapperClass ?? ''}
            onChange={(e) => setSelectedWrapperClass(e.target.value)}
            disabled={dirty}
            title={dirty ? 'Save or revert this wrapper before switching class' : undefined}
            className="text-xs font-mono bg-muted/20 border border-border/40 rounded px-2 py-1.5 focus:outline-none focus:ring-1 focus:ring-primary/50 max-w-[220px] truncate disabled:opacity-60 disabled:cursor-not-allowed"
          >
            {modelSources.map(s => (
              <option key={s.classIri} value={s.classIri}>{s.classIri.replace(/^.*[/#:]/, '')}</option>
            ))}
          </select>
          {dirty && (
            <span
              data-testid="dataset-wrapper-unsaved"
              role="status"
              className="text-[11px] font-mono text-warning shrink-0"
            >
              ● unsaved changes
            </span>
          )}
        </div>
        <div className="flex gap-2">
          {dirty && (
            <button
              type="button"
              data-testid="dataset-wrapper-revert"
              onClick={() => setWrapperText(savedText)}
              className="px-3 py-1.5 text-xs border border-border text-muted-foreground font-medium rounded hover:text-foreground hover:border-foreground/40"
            >
              Revert
            </button>
          )}
          {/* Until the editor holds its selection's wrapper, both are truly disabled (J8-F13). While
              a preview or save is in flight they are aria-disabled instead: a disabled button drops
              keyboard focus to <body> the moment it is pressed (third review of UA2). */}
          <button
            type="button"
            data-testid="dataset-wrapper-preview"
            onClick={() => { if (!wrapperPreviewLoading) onPreviewWrapper(); }}
            disabled={!wrapperSeeded}
            aria-disabled={wrapperPreviewLoading || undefined}
            aria-busy={wrapperPreviewLoading || undefined}
            className="px-3 py-1.5 text-xs bg-muted text-foreground font-medium rounded hover:bg-muted/80 flex items-center gap-2 disabled:opacity-50 aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
          >
            {wrapperPreviewLoading && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
            {previewUnavailable ? 'Validate' : 'Validate & Preview'}
          </button>
          <button
            type="button"
            data-testid="dataset-wrapper-save"
            onClick={() => { if (!busySaving) onSaveWrapper(); }}
            disabled={!wrapperSeeded}
            aria-disabled={busySaving || undefined}
            aria-busy={savingWrapper || undefined}
            aria-describedby={describedBy}
            {...readOnlyProps(readOnlyReason, DATASET_READ_ONLY_NOTE)}
            className="px-3 py-1.5 text-xs bg-primary text-primary-foreground font-medium rounded hover:bg-primary/90 flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:cursor-not-allowed"
          >
            {savingWrapper && <Loader2 size={12} className="animate-spin" aria-hidden="true" />}
            {savingWrapper ? 'Saving…' : 'Save Wrapper'}
          </button>
        </div>
      </div>
      <span
        data-testid="dataset-wrapper-expansion-badge"
        title={badge.title}
        className={`inline-flex items-center gap-1.5 self-start px-2 py-1 rounded border text-xs font-mono shrink-0 ${
          badge.tone === 'expanded'
            ? 'border-success/30 bg-success/10 text-success'
            : badge.tone === 'unchecked'
              ? 'border-border bg-muted/10 text-muted-foreground'
              : 'border-warning/30 bg-warning/10 text-warning'
        }`}
      >
        <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
          badge.tone === 'expanded' ? 'bg-success' : badge.tone === 'unchecked' ? 'bg-muted-foreground' : 'bg-warning'
        }`} />
        {badge.text}
      </span>
      {badge.tone === 'expanded' && (
        <p
          data-testid="dataset-wrapper-expansion-scope"
          className="text-[11px] font-mono text-muted-foreground leading-relaxed -mt-2 shrink-0"
        >
          {expansionScope(enforcedConstraintClasses)}
        </p>
      )}
      <WrapperFindings validation={wrapperValidation} saveRefusal={saveRefusal} />
      <textarea
        data-testid="dataset-wrapper-editor"
        aria-label="Wrapper SQL"
        value={wrapperText}
        readOnly={!wrapperSeeded}
        aria-busy={!wrapperSeeded || undefined}
        onChange={(e) => setWrapperText(e.target.value)}
        className="w-full font-mono text-sm p-4 bg-muted/20 border border-border/40 rounded-lg focus:outline-none focus:ring-1 focus:ring-primary/50 resize-none h-48 shrink-0"
        placeholder="SELECT * FROM ${SNAPSHOT}"
      />
      <div className="flex-1 overflow-auto bg-muted/10 rounded-lg border border-border/40 min-h-[200px]">
        {wrapperPreviewData ? (
          <table data-testid="dataset-wrapper-preview-table" className="w-full text-left border-collapse text-xs whitespace-nowrap">
            <thead className="bg-muted/30 sticky top-0 z-10 backdrop-blur-sm">
              <tr>
                {/* A column aliased to a property IRI (the alias the wrapper's SQL must keep) is
                    headed by the property's name; the IRI stays on the heading. */}
                {wrapperPreviewData.headers.map((h, i) => (
                  <th key={i} data-column={h} title={isIri(h) ? h : undefined}
                    className="px-4 py-3 font-semibold font-mono tracking-tight text-foreground/80 border-b border-r last:border-r-0 border-border">
                    {isIri(h) ? localName(h) : h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {wrapperPreviewData.rows.length === 0 ? (
                <tr><td colSpan={wrapperPreviewData.headers.length} className="px-4 py-8 text-center text-muted-foreground font-mono">No data matched wrapper query</td></tr>
              ) : (
                wrapperPreviewData.rows.map((row, rowIdx) => (
                  <tr key={rowIdx} className="hover:bg-muted/20 transition-colors group">
                    {row.map((cell, colIdx) => (
                      <td key={colIdx} className="px-4 py-2 border-b border-r last:border-r-0 border-border/50 text-muted-foreground group-hover:text-foreground">
                        {cell !== null ? String(cell) : <span className="text-muted-foreground italic">NULL</span>}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        ) : wrapperValidation?.previewing ? (
          <div role="status" data-testid="dataset-wrapper-preview-loading" className="h-full flex items-center justify-center gap-2 text-muted-foreground text-xs font-mono">
            <Loader2 size={12} className="animate-spin" aria-hidden="true" /> Reading the wrapper’s first rows…
          </div>
        ) : wrapperValidation?.previewError ? (
          <div role="alert" data-testid="dataset-wrapper-preview-error" className="h-full flex items-center justify-center p-6 text-center text-error text-xs font-mono">
            No rows: {wrapperValidation.previewError}
          </div>
        ) : previewUnavailable ? (
          <div data-testid="dataset-wrapper-preview-unavailable" className="h-full flex items-center justify-center p-6 text-center text-muted-foreground text-xs font-mono leading-relaxed">
            {previewUnavailable}
          </div>
        ) : (
          <div className="h-full flex items-center justify-center text-muted-foreground text-xs font-mono">Run Validate & Preview to see results</div>
        )}
      </div>
    </div>
  );
};

/**
 * What Validate and Save said about the text on screen, pinned beside it (J4-F13): Save's
 * refusals in Save's own words — the dry run and the save share one server check, so what this
 * passes, Save accepts — or the verdict a save would store. Nothing when there is nothing to say.
 */
const WrapperFindings: React.FC<{ validation: WrapperValidation | null; saveRefusal: string | null }> = ({
  validation, saveRefusal,
}) => {
  const refusals = saveRefusal ? [saveRefusal] : (validation?.check?.refusals ?? []);
  if (refusals.length > 0) {
    return (
      <div role="alert" data-testid="dataset-wrapper-refusals"
        className="rounded-md border border-error/40 bg-error/5 px-3 py-2 text-[11.5px] text-foreground shrink-0 space-y-1">
        <div className="font-semibold text-error">
          {saveRefusal ? 'Save refused this wrapper:' : 'Save would refuse this wrapper:'}
        </div>
        <ul className="list-disc pl-5 space-y-1 font-mono text-[11px] break-words">
          {refusals.map((r) => <li key={r} data-testid="dataset-wrapper-refusal">{r}</li>)}
        </ul>
      </div>
    );
  }
  if (validation?.checking) {
    return (
      <p role="status" data-testid="dataset-wrapper-checking" className="flex items-center gap-1.5 text-[11px] font-mono text-muted-foreground shrink-0">
        <Loader2 size={11} className="animate-spin" aria-hidden="true" />
        Checking it against Save’s rules — {validation.checkReads === 'source'
          ? 'this reads the whole source table'
          : 'this counts and hashes every row of the copy'}, so it can take a while; the rows below do not wait for it.
      </p>
    );
  }
  if (validation?.checkError) {
    return (
      <p role="status" data-testid="dataset-wrapper-check-error" className="text-[11px] font-mono text-warning shrink-0">
        Couldn’t check it against Save’s rules: {validation.checkError} — the rows below are not a promise that Save accepts it.
      </p>
    );
  }
  const check = validation?.check;
  if (!check) return null;
  const unchecked = wrapperNotChecked(check.expansionStatus, check.expansionReason);
  return (
    <p role="status" data-testid="dataset-wrapper-check-ok" className="text-[11px] font-mono text-success shrink-0">
      Save would accept it
      {check.expansionStatus === 'EXPANDED'
        ? ' — verified round-trip, so it will read as Optimizable.'
        : unchecked
          ? unchecked.cause
            ? `. The check for optimization could not run: ${unchecked.cause}. It is retried at the next rebuild.`
            : '. It is checked for optimization at the next rebuild, once this dataset is in the active schema.'
          : ` — and mark it Opaque: ${check.expansionReason}`}
    </p>
  );
};
