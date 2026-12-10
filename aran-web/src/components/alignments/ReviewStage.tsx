import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, RotateCcw, Sparkles, X } from 'lucide-react';
import { CmdHeader } from '@/components/CmdHeader';
import { useConfirm } from '@/components/ui/useConfirm';
import { Table, type TableColumn } from '@/components/ui/Table';
import {
  queryReviewRows, REVIEW_PAGE_SIZE, scoreText,
  type ReviewKindFilter, type ReviewRow, type ReviewSide, type ReviewSort,
} from '@/lib/reviewQueue';
import { joinRelationshipOf, packJoinLabel, queriedRelationship, relationshipNameProblem } from '@/lib/joinDiscovery';
import { iriFragment } from '@/lib/iri';
import { useReadOnly } from '@/hooks/useProjectPermissions';

/**
 * Stage 3 — Review: every suggestion the model holds, as a list with its evidence (UI audit
 * J3-F15, J4-F26, J3-P7; §6.2's bulk accept and capped rendering).
 *
 * A wide pair used to queue 150 rows of "title / title / 35 %", accepted one at a time, failures in
 * another panel, nowhere to say why one was rejected — and join candidates lived only in the
 * discovery modal, so this stage was empty after a discovery run. Now:
 * - each row names `dataset.column` on both sides, its kind, the name it would be queried as, each
 *   method's score, and for a join the facts that can refute it and the tier it enters at;
 * - rows can be sorted, filtered, ticked in bulk and accepted or rejected together, with one
 *   optional reason kept on each decided row (`comment`);
 * - a row's label can be changed before it is accepted (a join's relationship, J3-F14);
 * - what happened to each row is said on that row; a refused one stays, with the server's reason;
 * - a rejection is remembered (neither discovery nor suggestions propose the pair again), so a bulk
 *   reject asks first, and the Rejected view lists every rejected pair with its reason and returns
 *   one to the queue (C2 review).
 *
 * Exemplars: Databricks' AI-suggested comments review, Airbyte's schema-change review, both bulk
 * with per-row outcome.
 */

export interface ReviewOutcome {
  ok: boolean;
  message?: string;
}

export interface ReviewDecision {
  /** `SUGGESTED` returns a rejected row to the queue. */
  status: 'ACCEPTED' | 'REJECTED' | 'SUGGESTED';
  ids: string[];
  /** The label a row is accepted under, when the reviewer changed it. */
  labels: Record<string, string>;
  comment: string;
}

/** What a decision did: each row's outcome, and what else happened (datasets enrolled for it). */
export interface ReviewResult {
  outcomes: Record<string, ReviewOutcome>;
  note?: string | null;
}

/** `tone` is a whole class name, never a suffix, so Tailwind's source scan can find it. */
const PairSide: React.FC<{ side: ReviewSide; tone?: 'text-primary' | 'text-accent' }> = ({ side, tone }) => (
  <>
    <div className="text-muted-foreground text-[10px]">{side.dataset}</div>
    <div className={tone ? `${tone} select-text` : 'select-text'} title={side.iri}>{side.column}</div>
  </>
);

// Neither list sorts from its headings: the Sort control orders both, the caption reads its order
// out, and "Select all shown" and the focus that follows a decision go by that order.
const REJECTED_COLUMNS: TableColumn<ReviewRow>[] = [
  { key: 'left', label: 'Dataset A · column', mono: true },
  { key: 'right', label: 'Dataset B · column', mono: true },
  { key: 'label', label: 'Label', mono: true },
  { key: 'reason', label: 'Reason', wrap: true },
  { key: 'actions', label: '', srLabel: 'Actions', align: 'right', sticky: 'right', wrap: true },
];

const QUEUE_COLUMNS: TableColumn<ReviewRow>[] = [
  { key: 'select', label: '', srLabel: 'Selected', width: '2rem' },
  { key: 'left', label: 'Dataset A · column', mono: true },
  { key: 'right', label: 'Dataset B · column', mono: true },
  { key: 'acceptAs', label: 'Accept as', wrap: true },
  { key: 'evidence', label: 'Evidence', wrap: true },
  { key: 'decision', label: 'Decision', width: '150px', sticky: 'right', wrap: true },
];

const ShowMore: React.FC<{ remaining: number; onMore: () => void; testId?: string }> = ({ remaining, onMore, testId }) => (
  <div className="p-2 border-t border-border/50 text-center">
    <button type="button" data-testid={testId} onClick={onMore}
      className="h-8 px-3 rounded border border-border hover:border-primary hover:text-primary text-[11px]">
      Show {Math.min(REVIEW_PAGE_SIZE, remaining)} more ({remaining} not shown)
    </button>
  </div>
);

interface ReviewStageProps {
  rows: ReviewRow[];
  /** Pairs rejected earlier, with their reasons — listed so a rejection can be found and undone. */
  rejected?: ReviewRow[];
  /** Applies a decision row by row; resolves with each row's outcome. */
  onDecide: (decision: ReviewDecision) => Promise<ReviewResult>;
  /** Where suggestions come from, for the empty state's way on. */
  onGoToAlign: () => void;
  /** The model could not be read — said instead of "nothing waiting". */
  loadError?: string | null;
  /** The model is still being read: the queue is unknown, not empty (review 2 of C2). */
  loading?: boolean;
}

export const ReviewStage: React.FC<ReviewStageProps> = ({ rows, rejected = [], onDecide, onGoToAlign, loadError = null, loading = false }) => {
  const readOnly = useReadOnly();
  const [confirm, confirmDialog] = useConfirm();
  const [view, setView] = useState<'waiting' | 'rejected'>('waiting');
  const [text, setText] = useState('');
  const [kind, setKind] = useState<ReviewKindFilter>('all');
  const [sort, setSort] = useState<ReviewSort>('score');
  const [shown, setShown] = useState(REVIEW_PAGE_SIZE);
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [outcomes, setOutcomes] = useState<Record<string, ReviewOutcome>>({});
  const [summary, setSummary] = useState<string | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const outcomeRef = useRef<HTMLParagraphElement | null>(null);
  /**
   * Where focus goes once decided rows leave the list (review 2 of C2): their row unmounts with the
   * button that was pressed, which dropped focus to <body>. The list as it was shown, the first
   * decided row's place in it, and the rows that left.
   */
  const focusAfter = useRef<{ view: 'waiting' | 'rejected'; order: string[]; index: number; left: Set<string> } | null>(null);

  const queried = useMemo(() => queryReviewRows(rows, { text, kind, sort }), [rows, text, kind, sort]);
  const rejectedShown = useMemo(() => queryReviewRows(rejected, { text, kind, sort }), [rejected, text, kind, sort]);
  const visible = queried.slice(0, shown);
  const liveIds = useMemo(() => new Set(rows.map((r) => r.mapping.id)), [rows]);
  const selected = [...checked].filter((id) => liveIds.has(id));
  const allShownChecked = visible.length > 0 && visible.every((r) => checked.has(r.mapping.id));
  const joins = rows.filter((r) => r.kind === 'join').length;
  /** What the row's box edits: a property's label, or a join's relationship name (J3-F14). */
  const editedOf = (r: ReviewRow) => labels[r.mapping.id]
    ?? (r.kind === 'join' ? joinRelationshipOf(r.mapping.label ?? '').relationship : r.label);
  const queriedOf = (r: ReviewRow) => (r.kind === 'join'
    ? `-[${queriedRelationship(r.label, editedOf(r))}]->`
    : iriFragment(editedOf(r).trim()));
  const labelProblem = (r: ReviewRow) => {
    const l = editedOf(r).trim();
    if (!l) return r.kind === 'join' ? 'A relationship name is needed to accept it.' : 'A label is needed to accept it.';
    return r.kind === 'join' ? relationshipNameProblem(l) : null;
  };
  /** The label a row is sent with when its box was changed: a join's packed `name|relationship|direction`. */
  const sentLabel = (r: ReviewRow): string | null => {
    const edited = labels[r.mapping.id];
    if (edited === undefined) return null;
    if (r.kind !== 'join') return edited.trim() === r.label ? null : edited.trim();
    const { relationship, direction } = joinRelationshipOf(r.mapping.label ?? '');
    return edited.trim() === relationship ? null : packJoinLabel(r.label, edited.trim(), direction);
  };

  const toggle = (id: string, on: boolean) => setChecked((prev) => {
    const next = new Set(prev);
    if (on) next.add(id); else next.delete(id);
    return next;
  });

  const decide = async (status: ReviewDecision['status'], ids: string[]) => {
    if (busy || ids.length === 0) return;
    // A rejection is remembered — the pair is not proposed again — so rejecting many asks first
    // and names that (the single-row reject stays one click: the Rejected view undoes it).
    if (status === 'REJECTED' && ids.length > 1) {
      const ok = await confirm({
        title: `Reject ${ids.length} suggestions?`,
        confirmLabel: `Reject ${ids.length}`,
        testId: 'align-review-reject-many',
        consequences: [
          `${ids.length} pairs leave this queue and are kept as rejected${reason.trim() ? ', with your reason on each' : ''}.`,
          'Auto-Infer Join Alignments and Suggest Property Alignments will not propose these pairs again.',
          'Each can be found under Rejected and returned to review.',
        ],
      });
      if (!ok) return;
    }
    const changed: Record<string, string> = {};
    // A row whose label its own Accept refuses is not accepted in bulk either (review 2 of C2): an
    // emptied box sent no label, and the row was accepted under the one the user had deleted.
    const skipped: Record<string, ReviewOutcome> = {};
    if (status === 'ACCEPTED') {
      for (const id of ids) {
        const r = rows.find((x) => x.mapping.id === id);
        const problem = r ? labelProblem(r) : null;
        if (problem) {
          skipped[id] = { ok: false, message: problem };
          continue;
        }
        const label = r ? sentLabel(r) : null;
        if (label !== null) changed[id] = label;
      }
    }
    const sent = ids.filter((id) => !skipped[id]);
    const fromView = view;
    const order = (fromView === 'rejected' ? rejectedShown.slice(0, shown) : visible).map((r) => r.mapping.id);
    setBusy(true);
    setSummary(null);
    try {
      const decided = sent.length === 0 ? { outcomes: {} as Record<string, ReviewOutcome>, note: null } : await onDecide({
        status, ids: sent, labels: changed, comment: status === 'SUGGESTED' ? '' : reason.trim(),
      });
      const result = { ...skipped, ...decided.outcomes };
      const note = decided.note;
      const left = new Set(ids.filter((id) => result[id]?.ok));
      if (left.size > 0) {
        const index = Math.min(...[...left].map((id) => order.indexOf(id)).filter((i) => i >= 0));
        focusAfter.current = { view: fromView, order, index: Number.isFinite(index) ? index : 0, left };
      }
      setOutcomes((prev) => ({ ...prev, ...result }));
      const done = ids.filter((id) => result[id]?.ok).length;
      const refused = ids.length - done;
      const verb = status === 'ACCEPTED' ? 'Accepted' : status === 'REJECTED' ? 'Rejected' : 'Returned to review:';
      const head = refused === 0
        ? `${verb} ${done}.`
        : `${verb} ${done}; ${refused} could not be — the reason is on ${refused === 1 ? 'its row' : 'each row'}.`;
      setSummary(note ? `${head} ${note}` : head);
      setChecked((prev) => new Set([...prev].filter((id) => !result[id]?.ok)));
    } finally {
      setBusy(false);
    }
  };

  const pairName = (r: ReviewRow) => `${r.left.column} ↔ ${r.right.column}`;
  const showMore = () => setShown((n) => n + REVIEW_PAGE_SIZE);

  // Once the decided rows have left the list: the next row that stayed, else the one before, else
  // the outcome line — which says what the decision did.
  useEffect(() => {
    const pending = focusAfter.current;
    if (!pending || busy) return;
    const listed = (pending.view === 'rejected' ? rejectedShown.slice(0, shown) : visible).map((r) => r.mapping.id);
    if (!loadError && listed.some((id) => pending.left.has(id))) return; // the re-read has not landed yet
    focusAfter.current = null;
    if (view !== pending.view) return;
    const stays = (id: string) => listed.includes(id) && !pending.left.has(id);
    const target = pending.order.slice(pending.index).find(stays)
      ?? pending.order.slice(0, pending.index).reverse().find(stays);
    const testId = pending.view === 'rejected' ? `align-review-unreject-${target}` : `align-review-check-${target}`;
    const control = target ? rootRef.current?.querySelector<HTMLElement>(`[data-testid="${testId}"]`) : null;
    (control ?? outcomeRef.current)?.focus();
  });

  const filters = (
    <div className="px-3 py-2 border-b border-border/50 flex flex-wrap items-center gap-2">
      <input
        type="search"
        data-testid="align-review-search"
        aria-label="Filter suggestions by dataset, column or label"
        placeholder="Filter by dataset, column or label…"
        value={text}
        onChange={(e) => { setText(e.target.value); setShown(REVIEW_PAGE_SIZE); }}
        className="h-8 flex-1 min-w-[180px] px-2 rounded border border-border bg-muted/20 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
      />
      <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        Kind
        <select data-testid="align-review-kind" value={kind} onChange={(e) => { setKind(e.target.value as ReviewKindFilter); setShown(REVIEW_PAGE_SIZE); }}
          className="h-8 px-2 rounded border border-border bg-muted/20 text-[11px] text-foreground">
          <option value="all">All</option>
          <option value="property">Properties</option>
          <option value="join">Joins</option>
        </select>
      </label>
      <label className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
        Sort
        <select data-testid="align-review-sort" value={sort} onChange={(e) => setSort(e.target.value as ReviewSort)}
          className="h-8 px-2 rounded border border-border bg-muted/20 text-[11px] text-foreground">
          <option value="score">Score, highest first</option>
          <option value="name">Column name</option>
          <option value="newest">Newest first</option>
        </select>
      </label>
    </div>
  );

  return (
    <div ref={rootRef} className="flex flex-col rounded-md border border-border bg-card overflow-hidden" data-testid="align-review">
      {confirmDialog}
      <CmdHeader
        command="Review suggestions"
        right={<span className="text-[10px] text-muted-foreground">{loading || loadError
          ? 'queue unknown'
          : `${rows.length} waiting · ${joins} from join discovery · ${rejected.length} rejected`}</span>}
      />

      {loadError ? (
        <p role="alert" className="p-4 text-[12px] text-error">The model could not be read, so the queue is unknown: {loadError}</p>
      ) : loading ? (
        <div className="p-4 space-y-2" data-testid="align-review-loading">
          <p role="status" className="text-[12px] text-muted-foreground">Reading the model…</p>
          {[0, 1, 2].map((i) => <div key={i} aria-hidden="true" className="h-8 rounded bg-muted/40 animate-pulse" />)}
        </div>
      ) : (
      <>
      {(rejected.length > 0 || view === 'rejected') && (
        <div role="group" aria-label="Which suggestions to list" className="px-3 pt-2 flex items-center gap-1.5 text-[11px]">
          {([['waiting', `Waiting (${rows.length})`], ['rejected', `Rejected (${rejected.length})`]] as const).map(([v, text]) => (
            <button
              key={v}
              type="button"
              data-testid={`align-review-view-${v}`}
              aria-pressed={view === v}
              onClick={() => { setView(v); setShown(REVIEW_PAGE_SIZE); }}
              className={`h-7 px-2.5 rounded border font-semibold focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                view === v ? 'border-primary/50 bg-primary/10 text-primary' : 'border-border text-muted-foreground hover:text-foreground'
              }`}
            >
              {text}
            </button>
          ))}
        </div>
      )}
      {/* One live region for every view, kept when the queue empties: "Accepted 1" and what was
          enrolled for it stay on screen after the last row leaves (C2 review). */}
      <p ref={outcomeRef} tabIndex={-1} role="status" aria-live="polite" data-testid="align-review-outcome" className="px-3 pt-1.5 text-[11px] text-foreground min-h-[1.25em] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring">
        {busy ? 'Applying…' : summary}
      </p>
      {view === 'rejected' ? (
        <>
          {filters}
          {rejectedShown.length === 0 ? (
            <p className="p-4 text-center text-[12px] text-muted-foreground" data-testid="align-review-rejected-empty">
              {rejected.length === 0 ? 'Nothing has been rejected.' : 'No rejected pair matches this filter.'}
            </p>
          ) : (
            <Table
              caption="Pairs rejected earlier — not proposed again until returned to review"
              columns={REJECTED_COLUMNS}
              rows={rejectedShown.slice(0, shown)}
              rowKey={(r) => r.mapping.id}
              getRowTestId={(r) => `align-review-rejected-row-${r.mapping.id}`}
              renderCell={{
                left: (r) => <PairSide side={r.left} />,
                right: (r) => <PairSide side={r.right} />,
                label: (r) => (
                  <>
                    <span className="text-[9px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded border border-border bg-muted/40 mr-1.5">{r.kind}</span>
                    {r.label}
                  </>
                ),
                reason: (r) => (
                  <div className="text-[11px]" data-testid={`align-review-rejected-reason-${r.mapping.id}`}>
                    {r.mapping.comment ? <q className="select-text">{r.mapping.comment}</q>
                      : <span className="text-muted-foreground">No reason given</span>}
                  </div>
                ),
                actions: (r) => {
                  const id = r.mapping.id;
                  const outcome = outcomes[id];
                  return (
                    <>
                      <button
                        type="button"
                        data-testid={`align-review-unreject-${id}`}
                        data-row-primary
                        disabled={busy}
                        {...readOnly.props}
                        onClick={() => void decide('SUGGESTED', [id])}
                        aria-label={`Return ${pairName(r)} to review`}
                        className="h-7 px-2.5 rounded border border-border text-[11px] inline-flex items-center gap-1 hover:border-primary hover:text-primary disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <RotateCcw size={11} aria-hidden="true" /> Return to review
                      </button>
                      {outcome && !outcome.ok && (
                        <div role="alert" className="mt-1 text-[10.5px] text-error">Not applied: {outcome.message}</div>
                      )}
                    </>
                  );
                },
              }}
            />
          )}
          {rejectedShown.length > shown && <ShowMore remaining={rejectedShown.length - shown} onMore={showMore} />}
        </>
      ) : rows.length === 0 ? (
        <div className="p-6 text-center text-[12px] text-muted-foreground flex flex-col items-center gap-2" data-testid="align-review-empty">
          <Sparkles size={16} aria-hidden="true" />
          <p>Nothing is waiting for review.</p>
          <p className="text-[11px]">
            Suggestions come from <b>Suggest Property Alignments</b> and <b>Auto-Infer Join Alignments</b>, in the Align stage.
          </p>
          <button type="button" onClick={onGoToAlign} className="mt-1 h-8 px-3 rounded border border-border hover:border-primary hover:text-primary text-[11px] font-semibold">
            Go to Align
          </button>
        </div>
      ) : (
        <>
          {filters}
          <div className="px-3 py-2 border-b border-border/50 bg-muted/10 flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-[11px] text-foreground">
              <input
                type="checkbox"
                data-testid="align-review-select-all"
                checked={allShownChecked}
                onChange={(e) => setChecked((prev) => {
                  const next = new Set(prev);
                  for (const r of visible) { if (e.target.checked) next.add(r.mapping.id); else next.delete(r.mapping.id); }
                  return next;
                })}
              />
              Select all {visible.length} shown
            </label>
            <input
              type="text"
              data-testid="align-review-reason"
              aria-label="Reason for this decision (optional, kept on each decided row)"
              placeholder="Reason (optional, kept on each row)"
              value={reason}
              maxLength={2000}
              onChange={(e) => setReason(e.target.value)}
              className="h-8 flex-1 min-w-[180px] px-2 rounded border border-border bg-muted/20 text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
            />
            <button
              type="button"
              data-testid="align-review-accept"
              disabled={busy || selected.length === 0}
              {...readOnly.props}
              onClick={() => void decide('ACCEPTED', selected)}
              className="h-8 px-3 rounded border border-success/40 bg-success/10 text-success text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Accept {selected.length} selected
            </button>
            <button
              type="button"
              data-testid="align-review-reject"
              disabled={busy || selected.length === 0}
              {...readOnly.props}
              onClick={() => void decide('REJECTED', selected)}
              className="h-8 px-3 rounded border border-error/40 bg-error/5 text-error text-[11px] font-semibold disabled:opacity-40 disabled:cursor-not-allowed"
            >
              Reject {selected.length} selected
            </button>
          </div>

          {queried.length === 0 ? (
            <p className="p-4 text-center text-[12px] text-muted-foreground">No suggestion matches this filter.</p>
          ) : (
            <Table
              caption={`Suggestions waiting for review, ${sort === 'score' ? 'highest score first' : sort === 'name' ? 'by column name' : 'newest first'}`}
              columns={QUEUE_COLUMNS}
              rows={visible}
              rowKey={(r) => r.mapping.id}
              getRowTestId={(r) => `align-review-row-${r.mapping.id}`}
              renderCell={{
                select: (r) => (
                  <input
                    type="checkbox"
                    data-testid={`align-review-check-${r.mapping.id}`}
                    data-row-primary
                    aria-label={`Select ${pairName(r)}`}
                    checked={checked.has(r.mapping.id)}
                    onChange={(e) => toggle(r.mapping.id, e.target.checked)}
                  />
                ),
                left: (r) => <PairSide side={r.left} tone="text-primary" />,
                right: (r) => <PairSide side={r.right} tone="text-accent" />,
                acceptAs: (r) => {
                  const id = r.mapping.id;
                  const problem = labelProblem(r);
                  return (
                    <>
                      <div className="flex items-center gap-1.5 mb-1">
                        <span className="text-[9px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded border border-border bg-muted/40">
                          {r.kind === 'join' ? 'join' : r.kind}
                        </span>
                        {r.kind === 'join' && (
                          <span className="text-[9px] font-bold tracking-wider px-1.5 py-0.5 rounded border bg-warning/10 text-warning border-warning/30" title="Nothing proves each row matches at most one row on the other side.">
                            hypothesis
                          </span>
                        )}
                      </div>
                      <input
                        type="text"
                        data-testid={`align-review-label-${id}`}
                        aria-label={r.kind === 'join' ? `Relationship name for ${pairName(r)}` : `Label to accept ${pairName(r)} under`}
                        value={editedOf(r)}
                        onChange={(e) => setLabels((prev) => ({ ...prev, [id]: e.target.value }))}
                        className="h-7 w-full min-w-[120px] px-1.5 rounded border border-border bg-muted/20 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
                      />
                      <div className="text-[10px] text-muted-foreground mt-0.5 font-mono">queried as <code className="select-text">{queriedOf(r)}</code></div>
                      {problem && <div className="text-[10px] text-warning mt-0.5">{problem}</div>}
                    </>
                  );
                },
                evidence: (r) => (
                  <div className="text-[10.5px]">
                    {/* What can refute the join leads; the score follows with its scale. */}
                    {r.facts.length > 0 && (
                      <ul className="mb-1 text-muted-foreground list-disc pl-4">
                        {r.facts.map((f) => <li key={f}>{f}</li>)}
                      </ul>
                    )}
                    <dl className="grid grid-cols-[auto_auto] gap-x-2 gap-y-0.5">
                      {r.scores.map((sc) => (
                        <React.Fragment key={sc.label}>
                          <dt className="text-muted-foreground">{sc.label}</dt>
                          <dd className="font-mono tabular-nums">{scoreText(sc.value)}</dd>
                        </React.Fragment>
                      ))}
                      {r.scores.length === 0 && (
                        <><dt className="text-muted-foreground">score</dt><dd className="font-mono">{scoreText(r.score)}</dd></>
                      )}
                    </dl>
                    {r.scoreNote && <div className="mt-0.5 text-muted-foreground">{r.scoreNote}</div>}
                    {r.mapping.comment && (
                      <div className="mt-1 text-muted-foreground" data-testid={`align-review-comment-${r.mapping.id}`}>
                        Earlier reason: <q className="select-text text-foreground">{r.mapping.comment}</q>
                      </div>
                    )}
                  </div>
                ),
                decision: (r) => {
                  const id = r.mapping.id;
                  const outcome = outcomes[id];
                  const problem = labelProblem(r);
                  return (
                    <>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          data-testid={`align-review-accept-${id}`}
                          disabled={busy || !!problem}
                          onClick={() => void decide('ACCEPTED', [id])}
                          aria-label={`Accept ${pairName(r)}`}
                          title={problem ?? 'Accept — it becomes an accepted alignment'}
                          {...readOnly.props}
                          className="p-1 rounded text-success hover:bg-success/15 border border-success/30 disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <Check size={12} aria-hidden="true" />
                        </button>
                        <button
                          type="button"
                          data-testid={`align-review-reject-${id}`}
                          disabled={busy}
                          onClick={() => void decide('REJECTED', [id])}
                          aria-label={`Reject ${pairName(r)}`}
                          title="Reject — kept as rejected, and not proposed again"
                          {...readOnly.props}
                          className="p-1 rounded text-error hover:bg-error/15 border border-error/30 disabled:opacity-40 disabled:cursor-not-allowed focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        >
                          <X size={12} aria-hidden="true" />
                        </button>
                      </div>
                      {outcome && !outcome.ok && (
                        <div role="alert" data-testid={`align-review-status-${id}`} className="mt-1 text-[10.5px] text-error">
                          Not applied: {outcome.message}
                        </div>
                      )}
                    </>
                  );
                },
              }}
            />
          )}
          {queried.length > shown && (
            <ShowMore remaining={queried.length - shown} onMore={showMore} testId="align-review-more" />
          )}
        </>
      )}
      </>
      )}
    </div>
  );
};
