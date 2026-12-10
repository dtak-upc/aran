import { describe, expect, it } from 'vitest';
import {
  alignmentStanding, compileBacklog, datasetsAwaitingCompile, joinPropertyName, joinTier, standingContext, waitingSentences,
} from './alignmentStanding';
import type { CubeEvidenceEdge, DatasetReach, MappingApplicationInfo } from '@/services/types';

const active = { id: 'v3', versionNumber: 3 };
const draft = { draftVersionId: 'v4', draftVersionNumber: 4 };
/** v3 is ACTIVE and it is this model's own last promote; v4 is its unpromoted draft. */
const ctx = { activeVersion: active, draft, baselineVersionId: 'v3' };
const applied = (versionId: string): { application: MappingApplicationInfo } =>
  ({ application: { state: 'APPLIED', versionId, reason: null } });

describe('alignmentStanding (J4-F5) — live, in a draft, pending or deferred, from the application row', () => {
  it('an accepted alignment in no compiled draft is not compiled', () => {
    expect(alignmentStanding({ application: null }, ctx).key).toBe('pending');
    expect(alignmentStanding({ application: { state: 'PENDING', versionId: null, reason: null } }, ctx).key)
      .toBe('pending');
  });

  it('compiled into the ACTIVE version is live', () => {
    const s = alignmentStanding(applied('v3'), ctx);
    expect(s.key).toBe('live');
    expect(s.detail).toContain('v3');
  });

  it('compiled into the pending draft waits for its promote', () => {
    expect(alignmentStanding(applied('v4'), ctx)).toMatchObject({ key: 'draft', label: 'in draft v4' });
  });

  it('after a promoted incremental add, the baseline\'s alignments are live — their row still names the old version', () => {
    // The server's state after rebuild → promote v1 → accept → "add without re-reading the
    // others" → promote v2 (IncrementalIntegrationServiceTest.full_incremental_cycle): the
    // incremental run sent only the new alignment, so the v1 rows keep versionId v1 while v2,
    // which carried their classes forward, is both the ACTIVE version and the model's baseline.
    const afterIncremental = { activeVersion: { id: 'v2', versionNumber: 2 }, draft: null, baselineVersionId: 'v2' };
    const carried = alignmentStanding(applied('v1'), afterIncremental);
    expect(carried.key).toBe('live');
    expect(carried.detail).toContain('v2');
    expect(alignmentStanding(applied('v2'), afterIncremental).key).toBe('live');
  });

  it('a full rebuild over an ACTIVE baseline never says "live once promoted" — the active schema may already serve it', () => {
    // Review UA5: a rebuild re-marks every APPLIED row with its draft, so a row v3 has served for
    // weeks reads "in draft v4". Its detail must not claim it is not live yet.
    const rebuild = { ...ctx, draft: { ...draft, mode: 'REBUILD' } };
    const s = alignmentStanding(applied('v4'), rebuild);
    expect(s).toMatchObject({ key: 'draft', label: 'in draft v4' });
    expect(s.detail).toContain('may already serve it');
    expect(s.detail).toContain('v3');
    expect(s.detail).not.toContain('live once that draft is promoted');
  });

  it('an incremental draft\'s own alignments are new, so they are live once that draft is promoted', () => {
    const incremental = { ...ctx, draft: { ...draft, mode: 'INCREMENTAL' } };
    expect(alignmentStanding(applied('v4'), incremental).detail).toContain('live once that draft is promoted');
  });

  it('a rebuild with no ACTIVE baseline to be served by is live once promoted', () => {
    const firstRebuild = { activeVersion: null, draft: { ...draft, mode: 'REBUILD' }, baselineVersionId: null };
    expect(alignmentStanding(applied('v4'), firstRebuild).detail).toContain('live once that draft is promoted');
  });

  it('a baseline alignment stays live while an incremental draft waits, and only the draft\'s own are "in draft"', () => {
    expect(alignmentStanding(applied('v1'), ctx).key).toBe('live');
    expect(alignmentStanding(applied('v4'), ctx).key).toBe('draft');
  });

  it('compiled into a version that is no longer active is not live — never shown as live', () => {
    // The model's baseline is not the ACTIVE version: a rollback or another project's promote.
    const replaced = { activeVersion: active, draft: null, baselineVersionId: 'v2' };
    expect(alignmentStanding(applied('v1'), replaced).key).toBe('stale');
    expect(alignmentStanding(applied('v1'), { activeVersion: active, draft: null, baselineVersionId: null }).key)
      .toBe('stale');
    expect(alignmentStanding(applied('v1'), { activeVersion: null, draft: null, baselineVersionId: 'v1' }).key)
      .toBe('stale');
  });

  it('a deferred alignment carries the compiler\'s reason', () => {
    const s = alignmentStanding({ application: { state: 'DEFERRED', versionId: null, reason: 'no join key' } }, ctx);
    expect(s.key).toBe('deferred');
    expect(s.detail).toContain('no join key');
  });

  it('a reason that ends its own sentence is not given a second full stop', () => {
    const s = alignmentStanding({ application: { state: 'DEFERRED', versionId: null,
      reason: 'Its classes are not in one integrated class yet: align them, then compile again.' } }, ctx);
    expect(s.detail).toContain('then compile again. It is not in the schema');
    expect(s.detail).not.toContain('..');
  });

  it('reads its context off the bundle', () => {
    expect(standingContext({
      activeVersion: active,
      latestDraftRun: { runId: 'r', mode: 'INCREMENTAL', draftVersionId: 'v4', draftVersionNumber: 4, compiledAt: '' },
      baselineVersionId: 'v3',
    })).toMatchObject({ activeVersion: active, draft: { draftVersionId: 'v4' }, baselineVersionId: 'v3' });
    expect(standingContext(null)).toEqual({ activeVersion: null, draft: null, baselineVersionId: null });
  });
});

describe('compileBacklog (J4-F5) — what the stepper calls "changes to compile"', () => {
  const live = { activeVersion: { id: 'v2', versionNumber: 2 }, draft: null, baselineVersionId: 'v2' };

  it('nothing to compile after a promoted incremental add, though the baseline rows name v1', () => {
    expect(compileBacklog([applied('v1'), applied('v2')], live, false))
      .toEqual({ changesToCompile: false, deferredCount: 0 });
  });

  it('a deferred alignment is counted, not called a change to compile — recompiling does not clear it', () => {
    const deferred = { application: { state: 'DEFERRED' as const, versionId: null, reason: 'no join key' } };
    expect(compileBacklog([applied('v1'), deferred], live, false))
      .toEqual({ changesToCompile: false, deferredCount: 1 });
  });

  it('a new accepted alignment, a replaced baseline or a required rebuild is a change to compile', () => {
    expect(compileBacklog([applied('v2'), { application: null }], live, false).changesToCompile).toBe(true);
    expect(compileBacklog([applied('v1')], { ...live, baselineVersionId: 'v1' }, false).changesToCompile).toBe(true);
    expect(compileBacklog([applied('v2')], live, true).changesToCompile).toBe(true);
  });

  it('a dataset that waits for a compile is a change to compile, with every alignment live', () => {
    expect(compileBacklog([applied('v2')], live, false, 1).changesToCompile).toBe(true);
    expect(compileBacklog([applied('v2')], live, false, 0).changesToCompile).toBe(false);
  });
});

describe('datasetsAwaitingCompile — enrolled datasets a compile would change, with the alignments all live', () => {
  const reach = (state: DatasetReach['state'], draftVersionNumber: number | null = null): DatasetReach =>
    ({ state, versionNumber: 2, draftVersionNumber, classes: [] });
  const ds = (id: string, r?: DatasetReach) => ({ id, name: `${id}.csv`, reach: r });

  it('names a dataset whose newest copy queries do not read, as the page names its datasets', () => {
    const labeled = { ...ds('d1', reach('LIVE_OLDER_COPY')), displayLabel: 'orders' };
    expect(datasetsAwaitingCompile([labeled], ['d1'], [], true))
      .toEqual([{ datasetId: 'd1', name: 'd1.csv', reason: 'newer-copy' }]);
  });

  it('names an enrolled dataset that is not in the active schema', () => {
    expect(datasetsAwaitingCompile([ds('d2', reach('NOT_COMPILED'))], ['d2'], ['d2'], true))
      .toEqual([{ datasetId: 'd2', name: 'd2.csv', reason: 'not-in-active' }]);
    // The list read carries no reach: the bundle's fact still holds.
    expect(datasetsAwaitingCompile([ds('d2')], ['d2'], ['d2'], true)).toHaveLength(1);
  });

  it('leaves out what already waits for a promote, what is read, and what it cannot tell', () => {
    const list = [
      ds('a', reach('LIVE_OLDER_COPY', 3)), // a draft already pins the newest copy
      ds('b', reach('IN_DRAFT', 3)),
      ds('c', reach('LIVE')),
      ds('d'), // no reach: unknown
      ds('e', reach('LIVE_OLDER_COPY')), // not enrolled
    ];
    expect(datasetsAwaitingCompile(list, ['a', 'b', 'c', 'd'], ['b'], true)).toEqual([]);
  });

  it('says nothing before the first promote, or while the datasets are unread', () => {
    expect(datasetsAwaitingCompile([ds('d1', reach('LIVE_OLDER_COPY'))], ['d1'], ['d1'], false)).toEqual([]);
    expect(datasetsAwaitingCompile(null, ['d1'], ['d1'], true)).toEqual([]);
  });
});

describe('waitingSentences — what the Compile stage says waits', () => {
  const w = (name: string, reason: 'newer-copy' | 'not-in-active') => ({ datasetId: name, name, reason });

  it('one sentence per reason, naming the datasets', () => {
    expect(waitingSentences([w('orders', 'newer-copy'), w('suppliers', 'not-in-active')])).toEqual([
      'orders has a newer copy that queries do not read yet: rebuild and promote to read it.',
      'suppliers is enrolled but not in the active schema: add it incrementally or rebuild, then promote.',
    ]);
    expect(waitingSentences([w('a', 'newer-copy'), w('b', 'newer-copy'), w('c', 'not-in-active'), w('d', 'not-in-active')])).toEqual([
      'a and b have newer copies that queries do not read yet: rebuild and promote to read them.',
      'c and d are enrolled but not in the active schema: add them incrementally or rebuild, then promote.',
    ]);
    expect(waitingSentences([])).toEqual([]);
  });

  it('offers the incremental add only when the page allows one', () => {
    expect(waitingSentences([w('suppliers', 'not-in-active')], false))
      .toEqual(['suppliers is enrolled but not in the active schema: rebuild, then promote.']);
    expect(waitingSentences(['a', 'b', 'c', 'd'].map((n) => w(n, 'not-in-active')), false))
      .toEqual(['4 enrolled datasets are not in the active schema: rebuild, then promote.']);
  });

  it('three names are listed, more are counted', () => {
    expect(waitingSentences(['a', 'b', 'c'].map((n) => w(n, 'not-in-active')))[0])
      .toBe('a, b and c are enrolled but not in the active schema: add them incrementally or rebuild, then promote.');
    expect(waitingSentences(['a', 'b', 'c', 'd'].map((n) => w(n, 'newer-copy')))[0])
      .toBe('4 datasets have newer copies that queries do not read yet: rebuild and promote to read them.');
  });
});

describe('joinTier (J4-F17) — the ACTIVE catalog\'s trust tier for an accepted join', () => {
  const edge = (propertyName: string, tier: CubeEvidenceEdge['tier']): CubeEvidenceEdge => ({
    propertyIri: `http://ex/${propertyName}`, propertyName, leftClassIri: 'a', rightClassIri: 'b',
    leftColIri: 'a/x', rightColIri: 'b/y', tier,
  });

  it('names the property the server mints: the relationship, else <label>_join, fragment-safe', () => {
    expect(joinPropertyName('authorKey|hasAuthor|forward')).toBe('hasAuthor');
    expect(joinPropertyName('join_id_id')).toBe('join_id_id_join');
    expect(joinPropertyName('k|has author|forward')).toBe('has_author');
    expect(joinPropertyName(null)).toBe('');
  });

  it('reads the tier off the matching edge', () => {
    const edges = [edge('hasAuthor', 'DECLARED'), edge('inVenue', 'HYPOTHESIS')];
    expect(joinTier({ kind: 'join', label: 'authorKey|hasAuthor|forward' }, edges)).toBe('DECLARED');
    expect(joinTier({ kind: 'join', label: 'v|inVenue|forward' }, edges)).toBe('HYPOTHESIS');
  });

  it('is unknown for a join the active schema does not serve, for a non-join, and without evidence', () => {
    expect(joinTier({ kind: 'join', label: 'k|notLive|forward' }, [edge('hasAuthor', 'DECLARED')])).toBeNull();
    expect(joinTier({ kind: 'class', label: 'Author' }, [edge('Author', 'DECLARED')])).toBeNull();
    expect(joinTier({ kind: 'join', label: 'k|hasAuthor|forward' }, null)).toBeNull();
  });
});
