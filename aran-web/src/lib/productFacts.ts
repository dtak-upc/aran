import { formatAge, formatDateTime, plural } from '@/lib/format';
import type {
  BuildLeaf, BuildPlanning, CopyNotServedReason, DataProduct, DataProductStatus, ProductSourceLeaf, SchemaVersion,
} from '@/services/types';
import { accessModeOf } from '@/lib/productAccessMode';

/**
 * What a data product's page says about its state, in words (UI Tier C1). Pure, so each sentence
 * is pinned by a test rather than read off a render.
 */

/**
 * Why a product is STALE (audit J6-F12: "a nightly-read product shows STALE with no reason"):
 * which version went active after its copy was built, and when. Null when the product is not
 * STALE, or the versions that would explain it are not known — then the badge stands alone rather
 * than beside a guess.
 */
export function staleReason(p: DataProduct, versions: readonly SchemaVersion[]): string | null {
  if (p.status !== 'STALE' || accessModeOf(p) !== 'MATERIALIZED') return null;
  const active = versions.find((v) => v.status === 'ACTIVE');
  if (!active) return null;
  const byId = new Map(versions.map((v) => [v.id, v]));
  const built = p.builtAgainstVersionId ? byId.get(p.builtAgainstVersionId) : undefined;
  const defined = byId.get(p.schemaVersionId);
  const when = active.promotedAt ? ` on ${formatDateTime(active.promotedAt)}` : '';
  const basis = built
    ? `its copy was built against v${built.versionNumber}`
    : defined
      ? `it was defined against v${defined.versionNumber} and no build since has been recorded`
      : 'its copy was built against an earlier version';
  return `Schema v${active.versionNumber} went active${when}; ${basis}. It keeps serving that copy until it is refreshed, which re-runs its query under v${active.versionNumber}.`;
}

/** The order a cube's status takes from its members: the worst one says what needs attention. */
const SEVERITY: DataProductStatus[] = ['READY', 'DRAFT', 'MATERIALIZING', 'STALE', 'FAILED'];

/** A cube's status, from its star products' (J6-F12: "a cube shows no status at all"). */
export function worstStatus(statuses: readonly DataProductStatus[]): DataProductStatus | null {
  if (statuses.length === 0) return null;
  return statuses.reduce((worst, s) => (SEVERITY.indexOf(s) > SEVERITY.indexOf(worst) ? s : worst));
}

function everyInWords(seconds: number): string {
  if (seconds % 86_400 === 0) return `${seconds / 86_400} day${seconds === 86_400 ? '' : 's'}`;
  if (seconds % 3_600 === 0) return `${seconds / 3_600} h`;
  return `${Math.round(seconds / 60)} min`;
}

/**
 * Why a live table's copy is not served, in a reader's words — the server's reason, never a guess
 * (review 2 of C1: the page said "past twice its refresh interval" on a deployment with placement
 * off, and the grace factor is configuration, not "twice").
 */
const COPY_NOT_SERVED: Record<CopyNotServedReason, string> = {
  PLACEMENT_OFF: 'physical placement is switched off on this deployment, so no lake copy stands in for a live table',
  NO_SCHEDULE: 'only a copy kept on an interval refresh may stand in for the live source',
  NEVER_REFRESHED: 'its interval refresh has never succeeded, so its age is unbounded',
  STALE: 'its last refresh is older than the staleness bound placement allows for its schedule',
};

function copyNotServedWhy(leaf: ProductSourceLeaf): string {
  if (leaf.copyNotServedBecause) return COPY_NOT_SERVED[leaf.copyNotServedBecause];
  // A server from before the reason was carried: say only what its schedule alone shows.
  return leaf.refreshEverySeconds == null
    ? COPY_NOT_SERVED.NO_SCHEDULE
    : 'placement’s freshness gate refuses it (its last refresh is past its bound, has never succeeded, or placement is off)';
}

/**
 * Which door may answer from a live table's copy (review 2 of C1). Placement runs where an OQL
 * query is planned and run — a build (`materialize-oql`), a preview and an agent's `read_product`
 * (`run-oql`) — but not where a JDBC statement over `products.<name>` expands a VIRTUAL product
 * (`materialize-product-sql` keeps `SourceAccess`'s live default, register V56). So for a VIRTUAL
 * product "the planner picks one per query" holds for previews and agent reads only.
 */
const LIVE_WITH_COPY_DOORS = {
  MATERIALIZED: 'the planner picks one each time it is built',
  VIRTUAL: 'a preview or an agent’s read may use the copy (the planner picks per query), while a JDBC read of the product always reads it live',
} as const;

/** The ACTIVE schema version a pinned copy belongs to (`ProductSources.schemaVersion`/`promotedAt`). */
export interface ProductPin {
  schemaVersion?: number | null;
  promotedAt?: string | null;
}

/**
 * A snapshot-served leaf whose reads serve the copy the ACTIVE graph pinned at the last promote,
 * while its dataset row has taken a newer one since (C1 review 3): `copyAt` is null because that
 * pinned copy's own age is recorded nowhere, and `newerCopyAt` is the row's copy no read serves.
 */
function pinnedBehind(leaf: ProductSourceLeaf): boolean {
  return leaf.copyServes === 'PINNED' && leaf.copyAt === null && !!leaf.newerCopyAt;
}

function pinnedCopy(pin: ProductPin | undefined): string {
  return pin?.schemaVersion != null
    ? `the copy pinned at v${pin.schemaVersion}${pin.promotedAt ? ` (promoted ${formatDateTime(pin.promotedAt)})` : ''}`
    : 'the copy the active schema pinned at its last promote';
}

/**
 * How fresh one dataset a product reads is (J6-F2): read live, or a lake copy of a stated age and
 * how it is kept — never "fresh" for a copy, and never a guessed date for one Aran did not record.
 * `reads` is the product's access mode: a MATERIALIZED product's leaves are what its build reads.
 * `pin` is the ACTIVE version a pinned copy belongs to, for a leaf whose row moved on since.
 */
export function leafFreshness(
  leaf: ProductSourceLeaf,
  now: number = Date.now(),
  reads: 'VIRTUAL' | 'MATERIALIZED' = 'VIRTUAL',
  pin?: ProductPin,
): string {
  if (leaf.datasetName === null) return 'This dataset no longer exists; reads through it fail.';
  if (leaf.access === 'LIVE') return 'Read live from the source on every read.';
  if (pinnedBehind(leaf)) {
    // The age of what is read is bounded by the promote that pinned it; the row's newer copy is a
    // fact about the dataset, never the age of what a read serves (C1 review 3).
    const atLeast = pin?.schemaVersion != null && pin.promotedAt
      ? `, at least ${formatAge(now - Date.parse(pin.promotedAt))} old` : '';
    const newer = leaf.newerCopyAt as string;
    return `Serves ${pinnedCopy(pin)}${atLeast} — a newer copy exists from ${formatDateTime(newer)} `
      + `(${formatAge(now - Date.parse(newer))} ago); no read serves it until the next promote.`;
  }
  const kept = leaf.refreshEverySeconds != null
    ? `, refreshed every ${everyInWords(leaf.refreshEverySeconds)}`
    : ', refreshed only by hand or a new upload';
  const taken = leaf.copyAt
    ? `taken ${formatAge(now - Date.parse(leaf.copyAt))} ago (${formatDateTime(leaf.copyAt)}${leaf.copyHow === 'REFRESHED' ? ', last refresh' : ''})`
    : 'taken before Aran recorded when';
  if (leaf.access === 'LIVE_WITH_COPY') {
    if (leaf.copyMayServe === false) {
      // Placement's freshness gate: only a copy an interval refresh keeps within its bound may
      // stand in for the live source (review of C1) — a one-off import never does.
      return `Read live on every read. Its lake copy, ${taken}${kept}, is not served: ${copyNotServedWhy(leaf)}.`;
    }
    return `Live source with a lake copy ${taken}${kept}; ${LIVE_WITH_COPY_DOORS[reads]}.`;
  }
  return `Lake copy ${taken}${kept}.`;
}

/** Whether a read may be answered from this leaf's lake copy — always for a snapshot, and for a
 *  live table only when placement may serve its copy (review of C1). */
function copyMayBeRead(leaf: ProductSourceLeaf): boolean {
  if (leaf.access === 'SNAPSHOT') return true;
  return leaf.access === 'LIVE_WITH_COPY' && leaf.copyMayServe !== false;
}

export type Liveness = 'live' | 'copies' | 'mixed' | 'unknown';

/**
 * Whether a product's reads are live (J6-F2: "live" only when every leaf is read live). A leaf
 * whose dataset is gone, or one read either way, makes it not wholly live.
 */
export function liveness(leaves: readonly ProductSourceLeaf[]): Liveness {
  if (leaves.length === 0) return 'unknown';
  // A live table whose copy the planner may not serve is read live, copy or not.
  const live = leaves.filter((l) => l.access === 'LIVE' || (l.access === 'LIVE_WITH_COPY' && l.copyMayServe === false)).length;
  const copies = leaves.filter((l) => l.access === 'SNAPSHOT').length;
  if (live === leaves.length) return 'live';
  if (copies === leaves.length) return 'copies';
  return 'mixed';
}

/** The oldest copy a product reads, for its summary line; null when none has a recorded age. */
export function oldestCopy(leaves: readonly ProductSourceLeaf[]): string | null {
  // Only copies a read may come from bound its freshness; a copy placement never serves does not.
  const ages = leaves.filter((l) => copyMayBeRead(l) && l.copyAt).map((l) => l.copyAt as string);
  if (ages.length === 0) return null;
  return ages.reduce((a, b) => (Date.parse(a) <= Date.parse(b) ? a : b));
}

/** The summary a VIRTUAL product's page leads with: what "recomputed on every read" reads from. */
export function virtualFreshnessSummary(leaves: readonly ProductSourceLeaf[], now: number = Date.now(), pin?: ProductPin): string {
  // A leaf whose dataset is gone is neither live nor a copy, and every read through it fails: that
  // is the first thing to say, not a liveness class (review 3 of C1).
  const gone = leaves.filter((l) => l.datasetName === null).map((l) => l.datasetId);
  if (gone.length > 0) {
    const named = gone.length === 1 ? gone[0] : `${gone.slice(0, -1).join(', ')} and ${gone[gone.length - 1]}`;
    return gone.length === 1
      ? `Its reads fail: the dataset ${named} it reads no longer exists.`
      : `Its reads fail: the datasets ${named} it reads no longer exist.`;
  }
  const kind = liveness(leaves);
  if (kind === 'live') return 'Every read recomputes it from live sources: it is as fresh as they are.';
  const oldest = oldestCopy(leaves);
  // A copy pinned behind its row has no recorded age, so it never counts as "the oldest taken N
  // ago"; what bounds it is the promote that pinned it (C1 review 3).
  const pinned = leaves.some(pinnedBehind)
    ? ` A copy pinned at ${pin?.schemaVersion != null ? `v${pin.schemaVersion}` : 'the last promote'} is read: it is at least ${
      pin?.promotedAt ? `${formatAge(now - Date.parse(pin.promotedAt))} old` : 'as old as that promote'
    }, and newer copies taken since are not read until the next promote.`
    : '';
  const age = (oldest ? ` The oldest copy it reads was taken ${formatAge(now - Date.parse(oldest))} ago.` : '') + pinned;
  if (kind === 'copies') {
    return `Every read recomputes it, but from lake copies, not live sources: it is as fresh as those copies.${age}`;
  }
  // A live table whose copy may serve does so for a preview or an agent's read, never for JDBC.
  const doors = leaves.some((l) => l.access === 'LIVE_WITH_COPY' && l.copyMayServe !== false)
    ? ' Through JDBC a live table is always read live; a preview or an agent’s read may use its copy.'
    : '';
  return `Every read recomputes it from a mix of live sources and lake copies: the copies bound how fresh it is.${age}${doors}`;
}

// ── What the last build read (UI Tier D6, audit J6-F16) ────────────────────────────────────────
//
// The page used to say "products over federated datasets materialize from the live source". Placement
// may have served an Every-refreshed copy instead, and a plan the optimizer cut short was only logged.
// The build now records what it read, and these say it — as that build's facts, never today's plan
// (`ProductSourcesList` is the forward-looking "what a refresh would read now"). Exemplars: dbt Cloud's
// run record of a model's last build, Foundry's build history, Snowflake's refresh history of a
// dynamic table (what a refresh actually did, beside what the definition says).

/** One source of the last build, in words — as it was read, and how old a copy was when the build ran. */
export function buildLeafWords(leaf: BuildLeaf, builtAt: string | null): string {
  if (leaf.read === 'LIVE') return 'Read live from the source.';
  if (leaf.read === 'COPY') {
    if (!leaf.copyAt) return 'A lake copy; its age was not recorded.';
    const taken = formatDateTime(leaf.copyAt);
    // Aged against the BUILD, not now: what the rows are as of is fixed when the build ran.
    const before = builtAt ? Date.parse(builtAt) - Date.parse(leaf.copyAt) : NaN;
    return Number.isFinite(before) && before >= 0
      ? `A lake copy taken ${taken}, ${formatAge(before)} before the build.`
      : `A lake copy taken ${taken}.`;
  }
  return 'How it was read could not be recorded.';
}

/** The line above the list: live, copies, or the mix — the case "from the live source" got wrong. */
export function buildSummary(leaves: readonly BuildLeaf[]): string {
  if (leaves.length === 0) return 'Its last build read no dataset.';
  const live = leaves.filter((l) => l.read === 'LIVE').length;
  const copies = leaves.filter((l) => l.read === 'COPY').length;
  const unknown = leaves.length - live - copies;
  if (unknown === leaves.length) return 'How its sources were read could not be recorded.';
  const parts: string[] = [];
  if (live > 0) parts.push(plural(live, 'live source', 'live sources'));
  if (copies > 0) parts.push(plural(copies, 'lake copy', 'lake copies'));
  const what = parts.join(' and ');
  if (unknown > 0) return `Built from ${what}; how ${unknown} other${unknown === 1 ? ' was' : 's were'} read could not be recorded.`;
  if (live > 0 && copies > 0) return `Built from ${what}.`;
  // One kind only: "only", with no count to read.
  if (live > 0) return 'Built from live sources only.';
  return copies === 1 ? 'Built from a lake copy only.' : 'Built from lake copies only.';
}

/**
 * The planner running out of budget on a build — null when it did not, or the build recorded no
 * planning (then nothing is claimed). The plan is still correct: the optimizer's degradation ladder
 * (D3) answers with the best implemented plan it had, or the structural program. What a reader needs
 * is that the build may have run slower than it had to, not the operator's setting that caused it.
 */
export function buildPlanningNote(planning: BuildPlanning | null | undefined): string | null {
  if (!planning?.degraded) return null;
  if (planning.degradation === 'STRUCTURAL_FALLBACK') {
    return 'The planner ran out of budget and no costed plan was ready, so this build used a structural plan: '
      + 'filters and projections placed sensibly, joins in the order they were written. It returns the same rows; it may have run slower than it needed to.';
  }
  const limit = planning.tripped === 'WALL_CLOCK' ? 'its time limit' : 'its search budget';
  return `The planner reached ${limit} while planning this build and used the best plan found so far. `
    + 'It returns the same rows a full search would; it may have run slower than it needed to.';
}

/** A usage kind in a reader's words; the products page and an agent share the preview route. */
export const USAGE_KIND_LABEL: Record<string, string> = {
  JDBC: 'JDBC statements',
  ICEBERG: 'Iceberg file reads',
  PREVIEW: 'previews on this page and agent reads (yours included)',
  MATERIALIZE: 'builds (refreshes)',
  EXPORT: 'exports',
};
