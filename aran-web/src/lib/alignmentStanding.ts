import type {
  CubeEdgeTier, CubeEvidenceEdge, Dataset, DraftRunInfo, IntegrationModelBundle, ModelMapping, VersionRef,
} from '@/services/types';

/**
 * Where one accepted alignment stands against the tenant's schema (audit J4-F5): is it what the
 * active schema serves, is it waiting in a compiled draft, or has it not been compiled at all?
 * Read from the mapping's application row (V19) and the model's lineage — the server's record,
 * not a guess from counts.
 */
export type AlignmentStandingKey = 'live' | 'draft' | 'pending' | 'deferred' | 'stale';

export interface AlignmentStanding {
  key: AlignmentStandingKey;
  label: string;
  /** The sentence behind the chip — its title and its accessible description. */
  detail: string;
}

/** What a standing is measured against: three facts `GET /model` carries. */
export interface StandingContext {
  /** The tenant's ACTIVE schema version. */
  activeVersion?: VersionRef | null;
  /** The model's compiled draft still awaiting promotion; `mode` is REBUILD or INCREMENTAL. */
  draft?: Pick<DraftRunInfo, 'draftVersionId' | 'draftVersionNumber'> & Partial<Pick<DraftRunInfo, 'mode'>> | null;
  /** The version the model's last promote made ACTIVE — its baseline. */
  baselineVersionId?: string | null;
}

export function standingContext(
  bundle: Pick<IntegrationModelBundle, 'activeVersion' | 'latestDraftRun' | 'baselineVersionId'> | null | undefined,
): StandingContext {
  return {
    activeVersion: bundle?.activeVersion ?? null,
    draft: bundle?.latestDraftRun ?? null,
    baselineVersionId: bundle?.baselineVersionId ?? null,
  };
}

/**
 * An APPLIED row names the version that compiled it, which is not always the version serving it.
 * An incremental run sends only the PENDING and DEFERRED alignments and carries everything its
 * baseline had forward, so after its promote the baseline's rows still name the old version while
 * the new ACTIVE one serves them (a rebuild re-marks every row). So while the model's baseline IS
 * the ACTIVE version, every APPLIED row of its lineage is live — except one compiled into the
 * pending draft, which only that draft carries. A baseline that is no longer ACTIVE (a rollback,
 * or another project's promote) serves none of them.
 */
export function alignmentStanding(
  mapping: Pick<ModelMapping, 'application'>,
  { activeVersion, draft, baselineVersionId }: StandingContext,
): AlignmentStanding {
  const app = mapping.application;
  if (!app || app.state === 'PENDING') {
    return {
      key: 'pending',
      label: 'not compiled',
      detail: 'Accepted, but in no compiled draft yet: rebuild (or add its source incrementally) to compile it.',
    };
  }
  if (app.state === 'DEFERRED') {
    return {
      key: 'deferred',
      label: 'deferred',
      // The server's reason is a sentence of its own, full stop included.
      detail: `The compiler deferred it${app.reason ? `: ${app.reason.trim().replace(/\.+$/, '')}` : ''}. It is not in the schema, and compiling again unchanged defers it again.`,
    };
  }
  if (activeVersion && app.versionId === activeVersion.id) {
    return { key: 'live', label: 'live', detail: `Compiled into the active schema v${activeVersion.versionNumber}.` };
  }
  const inDraft = !!draft && app.versionId === draft.draftVersionId;
  if (activeVersion && baselineVersionId === activeVersion.id && !inDraft) {
    return {
      key: 'live',
      label: 'live',
      detail: `In the active schema v${activeVersion.versionNumber}: compiled by an earlier run of this model and carried forward by every run promoted since.`,
    };
  }
  if (draft && inDraft) {
    // A full rebuild re-marks EVERY accepted row with its draft, so "in draft" cannot tell an
    // alignment the active baseline already serves from a new one (review UA5): the row that said
    // "live in v3" is overwritten. Say what is known rather than "live once promoted".
    if (draft.mode !== 'INCREMENTAL' && activeVersion && baselineVersionId === activeVersion.id) {
      return {
        key: 'draft',
        label: `in draft v${draft.draftVersionNumber}`,
        detail: `Compiled into draft v${draft.draftVersionNumber}, a full rebuild. The active schema v${activeVersion.versionNumber} may already serve it: a rebuild re-marks every alignment it compiles, so whether v${activeVersion.versionNumber} carried this one is not recorded.`,
      };
    }
    return {
      key: 'draft',
      label: `in draft v${draft.draftVersionNumber}`,
      detail: `Compiled into draft v${draft.draftVersionNumber}; live once that draft is promoted.`,
    };
  }
  return {
    key: 'stale',
    label: 'not live',
    detail: 'Compiled into a version that is no longer active (a rollback or another promote replaced it): rebuild and promote to bring it back.',
  };
}

/**
 * Who added an accepted row (J4-F14): the viewer, or a member named from the organization's member
 * list, which every member reads. An author the list no longer holds (they left) is said to be
 * another member, never guessed at.
 */
export function addedBy(
  author: string | null,
  currentUserId: string | null | undefined,
  memberName?: (userId: string) => string | undefined,
): string | null {
  if (!author) return null;
  if (currentUserId && author === currentUserId) return 'by you';
  const name = memberName?.(author);
  return name ? `by ${name}` : 'by another member';
}

/**
 * What the stepper says about the accepted work (J4-F5). "Changes to compile" means a compile would
 * change something: an alignment not compiled yet, one whose version is no longer served, a
 * required rebuild, or a dataset that waits for one. A DEFERRED alignment is none of these —
 * compiling again unchanged defers it again — so it is counted apart and said, instead of pinning
 * the stepper at "changes to compile".
 */
export function compileBacklog(
  accepted: Array<Pick<ModelMapping, 'application'>>,
  ctx: StandingContext,
  rebuildRequired: boolean,
  /** Datasets that wait for a compile (`datasetsAwaitingCompile`). */
  datasetsWaiting = 0,
): { changesToCompile: boolean; deferredCount: number } {
  let changesToCompile = rebuildRequired || datasetsWaiting > 0;
  let deferredCount = 0;
  for (const m of accepted) {
    const key = alignmentStanding(m, ctx).key;
    if (key === 'pending' || key === 'stale') changesToCompile = true;
    if (key === 'deferred') deferredCount++;
  }
  return { changesToCompile, deferredCount };
}

export interface WaitingDataset {
  datasetId: string;
  name: string;
  reason: 'newer-copy' | 'not-in-active';
}

/**
 * Enrolled datasets a compile would change although every alignment is live: one whose newest copy
 * queries do not read, and one the active schema does not hold. Without them the page said "up to
 * date" while both still waited. Only once a version is live: before the first compile everything
 * waits, and the stepper already says so. A dataset a draft already holds waits for a promote, not a
 * compile; one without a reach is unknown, not counted. Unread datasets: nothing is said.
 */
export function datasetsAwaitingCompile(
  datasets: ReadonlyArray<Pick<Dataset, 'id' | 'name' | 'reach'>> | null,
  enrolledIds: readonly string[],
  addableIds: readonly string[],
  hasLiveVersion: boolean,
): WaitingDataset[] {
  if (!hasLiveVersion || !datasets) return [];
  const out: WaitingDataset[] = [];
  for (const id of enrolledIds) {
    const d = datasets.find((x) => x.id === id);
    const reach = d?.reach;
    // Named as the rest of this page names a dataset, so the line matches the select under it.
    const name = d?.name ?? id.substring(0, 8);
    if (addableIds.includes(id) && reach?.state !== 'IN_DRAFT') {
      out.push({ datasetId: id, name, reason: 'not-in-active' });
    } else if (reach?.state === 'LIVE_OLDER_COPY' && reach.draftVersionNumber == null) {
      out.push({ datasetId: id, name, reason: 'newer-copy' });
    }
  }
  return out;
}

/** `a`, `a and b`, `a, b and c`; past three, null — the caller counts instead. */
function listed(names: string[]): string | null {
  if (names.length > 3) return null;
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/**
 * What the Compile stage says waits: one sentence per reason. An incremental add is offered only
 * when the page allows one (`canIncrement`): beside a required rebuild it would contradict the
 * banner above it.
 */
export function waitingSentences(waiting: readonly WaitingDataset[], canIncrement = true): string[] {
  const out: string[] = [];
  const copies = waiting.filter((w) => w.reason === 'newer-copy').map((w) => w.name);
  if (copies.length === 1) {
    out.push(`${copies[0]} has a newer copy that queries do not read yet: rebuild and promote to read it.`);
  } else if (copies.length > 1) {
    out.push(`${listed(copies) ?? `${copies.length} datasets`} have newer copies that queries do not read yet: rebuild and promote to read them.`);
  }
  const absent = waiting.filter((w) => w.reason === 'not-in-active').map((w) => w.name);
  if (absent.length === 1) {
    out.push(`${absent[0]} is enrolled but not in the active schema: ${canIncrement ? 'add it incrementally or rebuild' : 'rebuild'}, then promote.`);
  } else if (absent.length > 1) {
    const who = listed(absent);
    out.push(`${who ? `${who} are enrolled but` : `${absent.length} enrolled datasets are`} not in the active schema: ${canIncrement ? 'add them incrementally or rebuild' : 'rebuild'}, then promote.`);
  }
  return out;
}

/**
 * The local name of the join property a join alignment mints — `JoinLabel.propertyName()` on the
 * server, then `Names.iriFragment`: the relationship of `label|relationship|direction`, else
 * `<label>_join`. It is the `-[p]->` step OQL traverses, and the name cube-evidence reports.
 */
export function joinPropertyName(label: string | null): string {
  if (!label) return '';
  const [name, rel] = label.split('|');
  const property = rel && rel.trim() ? rel : `${name}_join`;
  return property.trim().replace(/[^A-Za-z0-9._-]/g, '_');
}

/**
 * A join alignment's trust tier in the ACTIVE catalog (audit J4-F17), from the query engine's
 * `cube-evidence` edges — `null` when the active schema has no edge for it (not compiled, not live,
 * or keyed on a composite that the evidence drops). Every accepted join starts as a HYPOTHESIS: it
 * is not a uniqueness guarantee, so per-key aggregates over it can double-count.
 */
export function joinTier(mapping: Pick<ModelMapping, 'kind' | 'label'>, edges: CubeEvidenceEdge[] | null): CubeEdgeTier | null {
  if (mapping.kind !== 'join' || !edges) return null;
  const name = joinPropertyName(mapping.label);
  if (!name) return null;
  const edge = edges.find((e) => e.propertyName === name);
  return edge ? edge.tier : null;
}

export const TIER_LABEL: Record<CubeEdgeTier, string> = {
  HYPOTHESIS: 'hypothesis',
  DECLARED: 'declared key',
  VERIFIED: 'verified key',
};

export const TIER_DETAIL: Record<CubeEdgeTier, string> = {
  HYPOTHESIS:
    'A hypothesis, not a uniqueness guarantee: nothing proves each row matches at most one row on the other side, so per-key aggregates can double-count.',
  DECLARED:
    'The source declares this as a foreign key. Trusted as declared; nothing has checked the data obeys it.',
  VERIFIED: 'The key was verified against the data.',
};
