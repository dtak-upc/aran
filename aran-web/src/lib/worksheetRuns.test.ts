import { describe, expect, it } from 'vitest';
import { IDLE_RUN, runOf, tabRunsReducer, type TabRuns } from './worksheetRuns';
import type { LastRun } from './workbenchRun';
import type { QueryFailure } from './queryFailure';
import type { OqlRewriteResult } from '../services/types';

const result = { headers: ['t'], headerNames: ['t'], rows: [['a']], rowCount: 1, truncated: false, elapsedMs: 3 };
const ran = (text: string): LastRun => ({ text, lang: 'oql', schemaVersion: 2, result });
const failure = { kind: 'syntax', heading: 'Syntax error', message: 'Expected literal' } as QueryFailure;

function start(runs: TabRuns, tabId: string, seq: number, kind: 'run' | 'page' | 'explain' = 'run'): TabRuns {
  return tabRunsReducer(runs, { type: 'start', tabId, kind, seq, at: 1000 });
}

describe('per-tab run lifecycle (audit §4.3 S5, rules R3 and R4)', () => {
  it('a running query shows neither a result nor an error, then settles on the result', () => {
    let runs = tabRunsReducer(start({}, 'a', 1), { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('Q1'), sql: 'S1' });
    runs = start(runs, 'a', 2);
    expect(runOf(runs, 'a')).toMatchObject({ running: { kind: 'run', seq: 2 }, failure: null, stopped: null });
    runs = tabRunsReducer(runs, { type: 'ran', tabId: 'a', seq: 2, lastRun: ran('Q2'), sql: 'S2' });
    expect(runOf(runs, 'a')).toMatchObject({ running: null, lastRun: { text: 'Q2', sql: 'S2' } });
  });

  it('a failure replaces the result — and the result actions go with it (R4, R3)', () => {
    let runs = tabRunsReducer(start({}, 'a', 1), { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('Q1'), sql: '' });
    runs = tabRunsReducer(start(runs, 'a', 2), { type: 'failed', tabId: 'a', seq: 2, failure, from: 4 });
    expect(runOf(runs, 'a')).toMatchObject({ running: null, lastRun: null, failure, failedFrom: 4 });
  });

  it('a response nobody is waiting for is dropped: a newer run, or Stop waiting (D7)', () => {
    let runs = start(start({}, 'a', 1), 'a', 2);
    runs = tabRunsReducer(runs, { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('old'), sql: '' });
    expect(runOf(runs, 'a').lastRun).toBeNull();
    runs = tabRunsReducer(runs, { type: 'stopped', tabId: 'a' });
    expect(runOf(runs, 'a')).toMatchObject({ running: null, stopped: 'run', lastRun: null, failure: null });
    runs = tabRunsReducer(runs, { type: 'ran', tabId: 'a', seq: 2, lastRun: ran('late'), sql: '' });
    expect(runOf(runs, 'a').lastRun).toBeNull();
    expect(runOf(runs, 'a').stopped).toBe('run');
  });

  it('stopping an Explain keeps the result exactly as starting it did, and drops every plan (R3)', () => {
    let runs = tabRunsReducer(start({}, 'a', 1), { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('Q'), sql: '' });
    runs = tabRunsReducer(start(runs, 'a', 2, 'explain'), { type: 'explained', tabId: 'a', seq: 2, ddl: 'CREATE VIEW old' });
    runs = start(runs, 'a', 3, 'explain');
    const kept = runOf(runs, 'a').lastRun;
    expect(kept?.text).toBe('Q');
    runs = tabRunsReducer(runs, { type: 'stopped', tabId: 'a' });
    expect(runOf(runs, 'a')).toMatchObject({ running: null, stopped: 'explain', explain: null, explainDdl: null, view: 'plan' });
    // The same object 'start' kept — not a copy, not cleared.
    expect(runOf(runs, 'a').lastRun).toBe(kept);
    // The stopped Explain's late answer is nobody's.
    runs = tabRunsReducer(runs, { type: 'explained', tabId: 'a', seq: 3, ddl: 'CREATE VIEW late' });
    expect(runOf(runs, 'a').explainDdl).toBeNull();
  });

  it('stopping a page fetch takes the result with it, as stopping a run does', () => {
    let runs = tabRunsReducer(start({}, 'a', 1), { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('Q'), sql: '' });
    runs = tabRunsReducer(start(runs, 'a', 2, 'page'), { type: 'stopped', tabId: 'a' });
    expect(runOf(runs, 'a')).toMatchObject({ stopped: 'page', lastRun: null });
  });

  it('each tab has its own lifecycle: a run lands in the tab it started from', () => {
    let runs = start({}, 'a', 1);
    runs = start(runs, 'b', 2);
    runs = tabRunsReducer(runs, { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('A'), sql: '' });
    expect(runOf(runs, 'a').lastRun?.text).toBe('A');
    expect(runOf(runs, 'b').running).not.toBeNull();
    expect(runOf(runs, 'c')).toBe(IDLE_RUN);
  });

  it('Explain keeps the result on screen and opens the plan; a run clears the plan', () => {
    let runs = tabRunsReducer(start({}, 'a', 1), { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('Q'), sql: '' });
    runs = start(runs, 'a', 2, 'explain');
    runs = tabRunsReducer(runs, { type: 'explained', tabId: 'a', seq: 2, ddl: 'CREATE VIEW …' });
    expect(runOf(runs, 'a')).toMatchObject({ lastRun: { text: 'Q' }, explainDdl: 'CREATE VIEW …', view: 'plan' });
    runs = start(runs, 'a', 3);
    expect(runOf(runs, 'a').explainDdl).toBeNull();
  });

  it("an Explain's SQL stays the Explain's: the run on screen keeps its own (R3)", () => {
    let runs = tabRunsReducer(start({}, 'a', 1), { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('Q'), sql: 'SQL of Q' });
    const explain = { sql: 'SQL of E', logicalPlan: '', optimizedPlan: '' } as unknown as OqlRewriteResult;
    runs = tabRunsReducer(start(runs, 'a', 2, 'explain'), { type: 'explained', tabId: 'a', seq: 2, explain });
    expect(runOf(runs, 'a').lastRun).toMatchObject({ text: 'Q', sql: 'SQL of Q' });
    expect(runOf(runs, 'a').explain?.sql).toBe('SQL of E');
    // Stopping a later Explain leaves the run's plan to be read with the run's SQL, not E's.
    runs = tabRunsReducer(start(runs, 'a', 3, 'explain'), { type: 'stopped', tabId: 'a' });
    expect(runOf(runs, 'a').lastRun?.sql).toBe('SQL of Q');
    expect(JSON.stringify(runOf(runs, 'a'))).not.toContain('SQL of E');
  });

  it('a new answer picks the tab it is read on, whatever tab the user was reading (S4)', () => {
    // The page object's run() settles on oql-results or oql-error: a run started while the Plan
    // tab is open must land on Results, or its grid would sit behind a tab nobody opened.
    let runs = tabRunsReducer(start({}, 'a', 1), { type: 'ran', tabId: 'a', seq: 1, lastRun: ran('Q'), sql: '' });
    runs = tabRunsReducer(runs, { type: 'view', tabId: 'a', view: 'plan' });
    expect(runOf(runs, 'a').view).toBe('plan');
    runs = tabRunsReducer(start(runs, 'a', 2), { type: 'ran', tabId: 'a', seq: 2, lastRun: ran('Q2'), sql: '' });
    expect(runOf(runs, 'a').view).toBe('results');
    runs = tabRunsReducer(runs, { type: 'view', tabId: 'a', view: 'sources' });
    runs = tabRunsReducer(start(runs, 'a', 3), { type: 'failed', tabId: 'a', seq: 3, failure, from: 0 });
    expect(runOf(runs, 'a').view).toBe('results');
  });

  it('clearing a tab keeps a run in flight in flight; forgetting drops the tab', () => {
    let runs = start({}, 'a', 1);
    runs = tabRunsReducer(runs, { type: 'clear', tabId: 'a' });
    expect(runOf(runs, 'a').running).not.toBeNull();
    runs = tabRunsReducer(runs, { type: 'forget', tabId: 'a' });
    expect(runs).toEqual({});
  });
});
