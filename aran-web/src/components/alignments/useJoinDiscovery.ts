import { useRef, useState, type ComponentProps } from 'react';
import { api } from '@/services/api';
import type { IntegrationModelBundle, JoinSuggestionInput, ModelMapping } from '@/services/types';
import { errorMessage } from '@/lib/errors';
import { alignedJoinLabel, discoveryKey, parseDiscoveryResult, type JoinDiscoveryRun } from '@/lib/joinDiscovery';
import { isSendable, refusalOutcome } from './candidateAccept';
import type { JoinDiscoveryModal } from './JoinDiscoveryModal';
import type { CandidateOutcome, JoinCandidate } from './types';

/** How many join candidates one discovery run keeps for review: the strongest, never zero-score ones. */
const KEPT_CANDIDATES = 50;

/**
 * Join discovery over the Align stage's pair (UI-OD7: run only on an explicit action): the run and
 * its settings, the candidates it kept for Review (J4-F26) and what accepting each one did. `reset`
 * drops the run, as a new pair or project must; `modalProps` drive the discovery modal.
 */
export function useJoinDiscovery({ projectId, leftId, rightId, bundle, refreshModel, ensureEnrolled }: {
  projectId: string | null;
  leftId: string | null;
  rightId: string | null;
  bundle: IntegrationModelBundle | null;
  refreshModel: () => Promise<unknown>;
  /** Enrols the datasets an alignment needs; the sentence for what it enrolled, or null. */
  ensureEnrolled: (datasetIds: Array<string | null>) => Promise<string | null>;
}) {
  const [showDiscovery, setShowDiscovery] = useState(false);
  const [discoveryThreshold, setDiscoveryThreshold] = useState(0.0);
  const [discoveryMethod, setDiscoveryMethod] = useState<'ml' | 'exact'>('exact');
  const [discoveryStrictness, setDiscoveryStrictness] = useState(0.25);
  const [discovering, setDiscovering] = useState(false);
  const [discoveryError, setDiscoveryError] = useState<string | null>(null);
  const [discoveryRun, setDiscoveryRun] = useState<JoinDiscoveryRun | null>(null);
  const [settledDiscoveryRunId, setSettledDiscoveryRunId] = useState<number | null>(null);
  /** The run is shown only under the key of the pair and settings it was computed for (J3-F3). */
  const [discoveryRunKey, setDiscoveryRunKey] = useState<string | null>(null);
  /** What happened to the run's candidates in the review queue (J4-F26). */
  const [keptNote, setKeptNote] = useState<string | null>(null);
  const currentDiscoveryKey = discoveryKey({
    projectId, left: leftId, right: rightId,
    method: discoveryMethod, strictness: discoveryStrictness, threshold: discoveryThreshold,
  });
  const discoveryRanForCurrent = discoveryRun !== null && discoveryRunKey === currentDiscoveryKey;
  const shownDiscoveryRun = discoveryRanForCurrent ? discoveryRun : null;
  const discoveryCandidates: JoinCandidate[] = shownDiscoveryRun?.candidates ?? [];
  const [selectedCandidates, setSelectedCandidates] = useState<Record<number, boolean>>({});
  const [acceptingCandidates, setAcceptingCandidates] = useState(false);
  const [candidateOutcomes, setCandidateOutcomes] = useState<Record<number, CandidateOutcome>>({});
  const [candidateLabels, setCandidateLabels] = useState<Record<number, string>>({});
  const discoveryRunIdRef = useRef(0);

  const resetDiscovery = () => {
    discoveryRunIdRef.current++;
    setDiscovering(false);
    setDiscoveryRun(null);
    setDiscoveryRunKey(null);
    setSelectedCandidates({});
    setCandidateOutcomes({});
    setCandidateLabels({});
    setDiscoveryError(null);
    setKeptNote(null);
    setShowDiscovery(false);
  };

  /**
   * Keep a run's candidates as SUGGESTED joins, so the Review stage holds them after the modal
   * closes (J4-F26). The strongest {@link KEPT_CANDIDATES} with a score above zero; a pair already
   * decided is not proposed again (the server's rule). A failure is said, never fatal: the run's
   * own candidates are still in the modal.
   */
  const keepCandidates = async (run: JoinDiscoveryRun): Promise<void> => {
    if (!projectId) return;
    const scored = run.candidates.filter((c) => c.score > 0).length;
    // The cap is said, with what it left out: those exist only in this window (review 2 of C2).
    const capped = scored > KEPT_CANDIDATES
      ? ` — the strongest ${KEPT_CANDIDATES} of ${scored}; the other ${scored - KEPT_CANDIDATES} were not kept and are listed only here.`
      : '.';
    const keep: JoinSuggestionInput[] = run.candidates
      .filter((c) => c.score > 0)
      .slice()
      .sort((a, b) => b.score - a.score)
      .slice(0, KEPT_CANDIDATES)
      .map((c) => ({
        iriA: c.iriA,
        iriB: c.iriB,
        label: c.label,
        evidence: {
          score: c.score, method: run.method, threshold: run.threshold,
          columnA: c.columnA ?? null, columnB: c.columnB ?? null,
          evidence: c.evidence ?? null, discoveredAt: new Date().toISOString(),
        },
      }));
    if (keep.length === 0) return;
    try {
      const before = new Set((bundle?.mappings ?? []).map((m) => m.id));
      const rows = await api.keepJoinSuggestions(projectId, keep);
      const fresh = rows.filter((m) => !before.has(m.id) && m.status === 'SUGGESTED').length;
      setKeptNote(fresh > 0
        ? `${fresh} candidate${fresh === 1 ? '' : 's'} kept in Review${capped}`
        : `Every candidate pair was already in the model — none added to Review${capped}`);
      await refreshModel();
    } catch (err: unknown) {
      setKeptNote(`The candidates could not be kept for review: ${errorMessage(err, 'unknown error')}. They are still listed here.`);
    }
  };

  // Join discovery runs only on an explicit action (UI-OD7, audit J3-F12).
  const handleRunDiscovery = async () => {
    if (!leftId || !rightId) return;
    const runId = ++discoveryRunIdRef.current;
    const settings = { runId, threshold: discoveryThreshold, method: discoveryMethod };
    setDiscovering(true);
    setDiscoveryError(null);
    setKeptNote(null);
    const runKey = currentDiscoveryKey;
    setDiscoveryRun(null);
    setDiscoveryRunKey(null);
    setSelectedCandidates({});
    setCandidateOutcomes({});
    setCandidateLabels({});
    try {
      const res = await api.runOperatorJob('join-discovery', {
        operation: 'discover',
        parameters: {
          datasetIdA: leftId,
          datasetIdB: rightId,
          threshold: String(discoveryThreshold),
          method: discoveryMethod,
          strictness: String(discoveryStrictness),
        },
      });
      if (runId !== discoveryRunIdRef.current) return;
      if (res.success && res.data && res.data.candidates) {
        const run = parseDiscoveryResult(res.data, settings);
        // Kept BEFORE the run settles: an accept from the modal then finds the kept row and accepts
        // it, instead of racing it with a second, separate add.
        await keepCandidates(run);
        if (runId !== discoveryRunIdRef.current) return;
        setDiscoveryRun(run);
        setDiscoveryRunKey(runKey);
        setSelectedCandidates({});
      } else {
        setDiscoveryError(res.errorMessage || 'Discovery failed to return candidates');
      }
    } catch (err: unknown) {
      if (runId !== discoveryRunIdRef.current) return;
      setDiscoveryError(errorMessage(err, 'An unexpected error occurred during discovery.'));
    } finally {
      if (runId === discoveryRunIdRef.current) {
        setDiscovering(false);
        setSettledDiscoveryRunId(runId);
      }
    }
  };

  /** The model's join row for a candidate's pair, in either direction (J3-F16). */
  const joinRowFor = (cand: JoinCandidate): ModelMapping | undefined => (bundle?.mappings ?? []).find(
    (m) => m.kind === 'join'
      && ((m.sourceIri === cand.iriA && m.targetIri === cand.iriB) || (m.sourceIri === cand.iriB && m.targetIri === cand.iriA)));

  /**
   * Why a candidate cannot be accepted here: it is already aligned, or was rejected. A SUGGESTED
   * row for the pair is the candidate itself, kept for review — accepting it here accepts that row.
   */
  const candidateUnavailable: Record<number, string> = {};
  discoveryCandidates.forEach((cand, idx) => {
    const existing = joinRowFor(cand);
    if (existing && existing.status !== 'SUGGESTED' && candidateOutcomes[idx]?.state !== 'added') {
      candidateUnavailable[idx] = existing.status === 'ACCEPTED'
        ? `already aligned as ${alignedJoinLabel(cand, bundle?.mappings ?? []) ?? 'an existing join'}`
        : 'rejected earlier — Review › Rejected can return it to the queue';
    }
  });

  /**
   * Accept the selected candidates, one request each, and say what happened to each (J3-F4 /
   * J4-F9). A candidate kept in Review is accepted as that row (with the label the modal set); one
   * the model does not hold is added. The datasets they join are enrolled first (J4-F15).
   */
  const handleAcceptCandidates = async (labels: Record<number, string> = {}) => {
    if (!projectId || acceptingCandidates) return;
    setAcceptingCandidates(true);
    const outcomes: Record<number, CandidateOutcome> = { ...candidateOutcomes };
    let failed = 0;
    let enrolNote: string | null = null;
    try {
      enrolNote = await ensureEnrolled([leftId, rightId]);
    } catch (err: unknown) {
      setDiscoveryError(errorMessage(err, 'Enrollment failed'));
      setAcceptingCandidates(false);
      return;
    }
    for (let idx = 0; idx < discoveryCandidates.length; idx++) {
      const cand = discoveryCandidates[idx];
      const label = (labels[idx] ?? candidateLabels[idx] ?? cand.label).trim();
      if (!isSendable({
        selected: !!selectedCandidates[idx], unavailable: candidateUnavailable[idx], outcome: outcomes[idx], label,
      })) {
        if (outcomes[idx]?.state === 'failed') failed++;
        continue;
      }
      try {
        const kept = joinRowFor(cand);
        if (kept && kept.status === 'SUGGESTED') {
          await api.patchMapping(projectId, kept.id, 'ACCEPTED',
            // comment '' clears a reason a returned rejection kept (review 2 of C2).
            label !== (kept.label ?? '') ? { label, comment: '' } : { comment: '' });
        } else {
          await api.addMapping(projectId, { kind: 'join', sourceIri: cand.iriA, targetIri: cand.iriB, label });
        }
        outcomes[idx] = { state: 'added' };
      } catch (err: unknown) {
        outcomes[idx] = refusalOutcome(err, label);
        failed++;
      }
    }
    setCandidateOutcomes(outcomes);
    if (enrolNote) setKeptNote(enrolNote);
    await refreshModel();
    setAcceptingCandidates(false);
    if (failed === 0) setShowDiscovery(false);
  };

  const modalProps: ComponentProps<typeof JoinDiscoveryModal> = {
    show: showDiscovery,
    onClose: () => setShowDiscovery(false),
    accepting: acceptingCandidates,
    outcomes: candidateOutcomes,
    labels: candidateLabels,
    onLabelChange: (idx, label) => setCandidateLabels((prev) => ({ ...prev, [idx]: label })),
    unavailable: candidateUnavailable,
    threshold: discoveryThreshold,
    setThreshold: setDiscoveryThreshold,
    method: discoveryMethod,
    setMethod: setDiscoveryMethod,
    strictness: discoveryStrictness,
    setStrictness: setDiscoveryStrictness,
    discovering,
    discoveryError,
    result: shownDiscoveryRun,
    settledRunId: discoveryRanForCurrent ? settledDiscoveryRunId : null,
    selectedCandidates,
    setSelectedCandidates,
    onRunDiscovery: () => void handleRunDiscovery(),
    onAcceptCandidates: (labels) => void handleAcceptCandidates(labels),
  };

  return {
    reset: resetDiscovery,
    open: showDiscovery,
    openModal: () => setShowDiscovery(true),
    run: () => void handleRunDiscovery(),
    candidates: discoveryCandidates,
    error: discoveryError,
    discovering,
    keptNote,
    modalProps,
  };
}
