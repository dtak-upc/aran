import { test, expect, type Page, type Route } from '@playwright/test';
import { openDemoSession } from './demoSession';
import { AlignmentsPage } from '../pages/AlignmentsPage';

/**
 * UI Tier C2 — the Alignments stage layout, in a real browser, driven through the REAL page object
 * every e2e spec uses (`e2e/pages/AlignmentsPage.ts`). The page object was rewritten with the page
 * (elements picked in the list twin instead of D3's `__data__`, explicit enrolment, stage tabs), and
 * `make e2e` is the only other place it runs — this is where its every method is exercised before
 * that, over a stubbed `/api` that keeps the model in memory like the server would.
 *
 * Nothing here is evidence about the engine: the integration, the compile job and the promote are
 * answered by this file. It is evidence that the page object drives the page.
 */

const PROBE = { username: 'aligner', email: 'aligner@example.com', name: 'Aligner' };
const ME = {
  userId: 'u-aligner', subject: 'sub-aligner', email: PROBE.email, displayName: 'Aligner', createdAt: '2026-09-01T00:00:00Z',
  tenants: [{ tenantId: 't-1', slug: 'acme', name: 'Acme', role: 'OWNER', joinedAt: '2026-09-01T00:00:00Z' }],
  features: { cubes: false },
};
const NS = 'http://www.essi.upc.edu/DTIM/NextiaDI/source/';
const ACM = `${NS}d-acm/acm`;
const RES = `${NS}d-res/researchers`;
const DBLP = `${NS}d-dblp/dblp`;

type Json = Record<string, unknown>;

function graph(datasetId: string, cls: string, props: string[]): Json {
  return {
    datasetId, graphUri: `urn:aran:source:${datasetId}`, tripleCount: props.length * 2, empty: false,
    nodes: [
      { id: cls, iri: cls, label: cls.split('/').pop(), type: 'class' },
      ...props.map((p) => ({ id: `${cls}/${p}`, iri: `${cls}/${p}`, label: p.split('.').pop(), type: 'datatype' })),
      { id: 'xsd', iri: 'http://www.w3.org/2001/XMLSchema#string', label: 'xsd:string', type: 'xsd' },
    ],
    edges: props.flatMap((p) => [
      { source: `${cls}/${p}`, target: cls, label: 'domain' },
      { source: `${cls}/${p}`, target: 'xsd', label: 'range' },
    ]),
  };
}

const GRAPHS: Record<string, Json> = {
  'd-acm': graph('d-acm', ACM, ['title', 'author_ref', 'year']),
  'd-res': graph('d-res', RES, ['rid', 'full_name']),
  // A nested key that shares a label with a top-level one (F18): the page object must pick `title`.
  'd-dblp': graph('d-dblp', DBLP, ['conference.title', 'title']),
};

/** The server this spec stands in for: the model in memory, every call recorded. */
class StubServer {
  model: Json = {
    model: { id: 'm1', projectId: 'p1', createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z', activeIntegrationRunId: null, rebuildRequired: false },
    sources: [], mappings: [], constraints: [], integratedDatasetIds: [],
    latestDraftRun: null, baselineVersionId: null, activeVersion: null,
  };
  versions: Json[] = [];
  calls: string[] = [];
  unexpected: string[] = [];
  private seq = 0;

  private mappings(): Json[] { return this.model.mappings as Json[]; }

  async handle(route: Route): Promise<void> {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const key = `${req.method()} ${path}`;
    this.calls.push(key);
    const json = (body: unknown, status = 200) => route.fulfill({ status, json: body });
    const body = () => (req.postDataJSON() ?? {}) as Json;

    if (path === '/api/me') return json(ME);
    if (key === 'GET /api/jobs') return json([]);
    // The shell's licence banner (D7, J7-F12) reads the organization's licence: an active one, no banner.
    if (key === 'GET /api/tenants/t-1/license') return json({ tenantId: 't-1', mode: 'unlimited', plan: 'ENTERPRISE', status: 'ACTIVE', mutationsAllowed: true, maxUsers: 2147483647, currentUsers: 1, maxProjects: 2147483647, currentProjects: 0, maxStorageBytes: null, storageBytesEstimate: null, maxMonthlyEgressBytes: null, egressBytesInWindow: null, egressWindowDays: 30, features: ['AUDIT_LOG_EXPORT'], expiresAt: null });
    if (key === 'GET /api/projects') return json([{ id: 'p1', name: 'c2-proj', color: '#5C49C4' }]);
    if (key === 'GET /api/repositories') return json([{ id: 'r1', projectId: 'p1', tenantId: 't-1', name: 'uploads', type: 'FILE_SYSTEM', description: '' }]);
    if (key === 'GET /api/datasets') {
      return json([
        { id: 'd-acm', repositoryId: 'r1', name: 'acm', description: '', snapshotId: 's1', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
        { id: 'd-res', repositoryId: 'r1', name: 'researchers', description: '', snapshotId: 's2', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
        { id: 'd-dblp', repositoryId: 'r1', name: 'dblp', description: '', snapshotId: 's3', bootstrapStatus: 'READY', accessMode: 'SNAPSHOT' },
      ]);
    }
    if (key === 'GET /api/projects/p1/model') return json(this.model);
    if (key.startsWith('GET /api/graph/source/')) return json(GRAPHS[path.split('/').pop() ?? ''] ?? { empty: true, nodes: [], edges: [] });
    if (key === 'POST /api/operators/query-engine/invoke') {
      return json({ success: true, data: { evidence: JSON.stringify({ classes: [], edges: [] }) } });
    }
    if (key === 'POST /api/projects/p1/model/sources') {
      const { datasetId } = body() as { datasetId: string };
      const cls = ({ 'd-acm': ACM, 'd-res': RES, 'd-dblp': DBLP } as Record<string, string>)[datasetId];
      this.model.sources = [...(this.model.sources as Json[]), { id: `src-${datasetId}`, datasetId, classIri: cls, wrapperSql: null }];
      return json([]);
    }
    if (key === 'POST /api/projects/p1/model/mappings') {
      const m = { id: `m${++this.seq}`, status: 'ACCEPTED', evidence: null, author: 'u-aligner', comment: null, createdAt: new Date().toISOString(), ...body() };
      this.model.mappings = [...this.mappings(), m];
      return json(m, 201);
    }
    if (req.method() === 'PATCH' && path.startsWith('/api/projects/p1/model/mappings/')) {
      const id = path.split('/').pop();
      const b = body();
      this.model.mappings = this.mappings().map((m) => (m.id === id ? { ...m, status: b.status, ...(b.label ? { label: b.label } : {}) } : m));
      return route.fulfill({ status: 204 });
    }
    if (key === 'POST /api/projects/p1/model/suggestions/joins') {
      const { candidates } = body() as { candidates: Json[] };
      const rows = candidates.map((c) => ({
        id: `k${++this.seq}`, kind: 'join', sourceIri: c.iriA, targetIri: c.iriB, label: c.label, status: 'SUGGESTED',
        evidence: c.evidence, author: 'u-aligner', comment: null, createdAt: new Date().toISOString(),
      }));
      this.model.mappings = [...this.mappings(), ...rows];
      return json(rows);
    }
    if (key === 'POST /api/projects/p1/model/validate') {
      return json({ status: 'ok', errorCode: null, message: null, integratedClasses: [], appliedMappingIds: [], deferred: [] });
    }
    if (key === 'POST /api/operators/join-discovery/submit') return json({ jobId: 'job-discover' });
    if (key === 'POST /api/projects/p1/model/compile') return json({ jobId: 'job-compile' }, 202);
    if (key.startsWith('GET /api/jobs/') && path.endsWith('/events')) {
      const job = this.job(path.split('/')[3]);
      return route.fulfill({ contentType: 'text/event-stream', body: `event: job\ndata: ${JSON.stringify(job)}\n\n` });
    }
    if (key.startsWith('GET /api/jobs/')) return json(this.job(path.split('/')[3]));
    if (key === 'GET /api/graph/schema/v-draft') {
      return json({ versionId: 'v-draft', graphUri: 'urn:aran:schema', tripleCount: 1, empty: false,
        nodes: [{ id: 'I', iri: 'http://www.essi.upc.edu/DTIM/NextiaDI/integration/Paper', label: 'Paper', type: 'class' }], edges: [] });
    }
    if (key === 'GET /api/schema/versions') return json(this.versions);
    if (key.startsWith('GET /api/schema/versions/') && path.includes('/diff/')) {
      return json({ addedClasses: [], removedClasses: [], changedClasses: [] });
    }
    if (key === 'GET /api/schema/versions/v-draft/promote-impact') {
      return json({ versionId: 'v-draft', versionNumber: 1, activeVersionNumber: null, canPromote: true,
        promoteRefusal: null, products: [], rules: [] });
    }
    if (key === 'POST /api/projects/p1/model/runs/run-1/promote') {
      this.versions = [{ id: 'v-draft', versionNumber: 1, status: 'ACTIVE', createdAt: new Date().toISOString(), createdBy: 'u-aligner', promotedAt: new Date().toISOString(), notes: null }];
      this.model = { ...this.model, latestDraftRun: null, activeVersion: { id: 'v-draft', versionNumber: 1 }, baselineVersionId: 'v-draft',
        model: { ...(this.model.model as Json), activeIntegrationRunId: 'run-1' } };
      return route.fulfill({ status: 204 });
    }
    this.unexpected.push(key);
    return json({ title: 'Unanswered', status: 500, detail: `c2-alignments does not answer ${key}` }, 500);
  }

  private job(id: string): Json {
    const base = { id, tenantId: 't-1', projectId: 'p1', status: 'SUCCEEDED', params: {}, createdBy: 'u-aligner',
      createdAt: new Date().toISOString(), startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(),
      errorCode: null, errorMessage: null, progressStage: null, progressPercent: 100 };
    if (id === 'job-discover') {
      return { ...base, jobType: 'operator:join-discovery', result: {
        candidates: JSON.stringify([
          { iriA: `${ACM}/author_ref`, iriB: `${RES}/rid`, label: 'join_author_ref_rid', score: 0.49, columnA: 'author_ref', columnB: 'rid' },
          { iriA: `${ACM}/year`, iriB: `${RES}/full_name`, label: 'join_year_full_name', score: 0.02, columnA: 'year', columnB: 'full_name' },
        ]),
        pairsScored: '6', profiledColumnsA: '3', profiledColumnsB: '2', datasetNameA: 'acm', datasetNameB: 'researchers',
      } };
    }
    return { ...base, jobType: 'model:compile', result: {
      draftVersionId: 'v-draft', draftVersionNumber: '1', tripleCount: '12', unusedAlignments: '[]', turtle: '',
      integrationRunId: 'run-1', appliedMappingIds: '', deferredMappingIds: '',
    } };
  }
}

async function stubbedSession(page: Page): Promise<StubServer> {
  const server = new StubServer();
  await page.route('**/api/**', (route) => server.handle(route));
  await openDemoSession(page, PROBE);
  return server;
}

test.describe('C2 — the Alignments page object drives the stage layout (stubbed session)', () => {
  test('selectSources enrols explicitly; addAlignment picks in the list twin, the shallowest of two same-named keys', async ({ page }) => {
    const server = await stubbedSession(page);
    const alignments = new AlignmentsPage(page);
    await alignments.goto();
    await alignments.selectProject('c2-proj');
    await expect(page.getByTestId('align-stepper')).toContainText('Enroll');
    await expect(page.getByTestId('align-stepper')).toContainText('Promote');

    await alignments.selectSources('acm', 'dblp');
    expect(server.calls.filter((c) => c === 'POST /api/projects/p1/model/sources')).toHaveLength(2);
    await alignments.addAlignment({ leftProp: 'acm', rightProp: 'dblp', label: 'Paper', kind: 'class' });
    await alignments.addAlignment({ leftProp: 'title', rightProp: 'title', label: 'title', kind: 'datatype' });

    const titleRow = (server.model.mappings as Json[]).find((m) => m.label === 'title');
    expect(titleRow?.targetIri, 'the top-level title, not conference.title').toBe(`${DBLP}/title`);

    // A second pair reuses a side: the reset-first order still reaches the new pair (F20).
    await alignments.selectSources('dblp', 'researchers');
    await alignments.addAlignment({ leftProp: 'title', rightProp: 'full_name', label: 'name', kind: 'datatype' });
    expect(server.unexpected).toEqual([]);
  });

  test('a join with a relationship, then discovery: candidates kept for review, one accepted from the panel', async ({ page }) => {
    const server = await stubbedSession(page);
    const alignments = new AlignmentsPage(page);
    await alignments.goto();
    await alignments.selectProject('c2-proj');
    await alignments.selectSources('acm', 'researchers');
    await alignments.addAlignment({ leftProp: 'year', rightProp: 'rid', label: 'yearKey', kind: 'join', relationship: 'inYear' });

    await alignments.runDiscovery();
    expect(await alignments.suggestions()).toEqual([
      { left: 'author_ref', right: 'rid' },
      { left: 'year', right: 'full_name' },
    ]);
    await alignments.acceptSuggestions([['author_ref', 'rid']]);
    const joins = (server.model.mappings as Json[]).filter((m) => m.kind === 'join');
    expect(joins.find((m) => m.sourceIri === `${ACM}/author_ref`)?.status).toBe('ACCEPTED');
    // The weaker candidate stays in Review, with its evidence.
    await alignments.openStage('review');
    await expect(page.getByTestId('align-review')).toContainText('year');
    await expect(page.getByTestId('align-review')).toContainText('exact join score');
    expect(server.unexpected).toEqual([]);
  });

  test('integrate and promote go through the Compile stage, the check first', async ({ page }) => {
    const server = await stubbedSession(page);
    const alignments = new AlignmentsPage(page);
    await alignments.goto();
    await alignments.selectProject('c2-proj');
    await alignments.selectSources('acm', 'researchers');
    await alignments.addAlignment({ leftProp: 'acm', rightProp: 'researchers', label: 'Thing', kind: 'class' });

    await alignments.integrate();
    expect(server.calls).toContain('POST /api/projects/p1/model/validate');
    await expect(page.getByTestId('align-draft-changes')).toBeVisible();
    await alignments.promote();
    // The person stays on the stage and reads that the version is live, with where to query it.
    await expect(page).toHaveURL(/\/alignments/);
    await expect(page.getByTestId('align-version-badge')).toContainText('v1 is live now.');
    await expect(page.getByTestId('align-version-badge').getByRole('link', { name: 'Query it in the workbench' }))
      .toHaveAttribute('href', '/oql');
    await expect(page.getByTestId('align-version-badge').getByRole('link', { name: 'See v1 in Schema versions' }))
      .toHaveAttribute('href', '/versions');
    expect(server.unexpected).toEqual([]);
  });

  test('the stage tabs are reachable from the keyboard and the Review stage reads aloud what it lists', async ({ page }) => {
    await stubbedSession(page);
    const alignments = new AlignmentsPage(page);
    await alignments.goto();
    await alignments.selectProject('c2-proj');
    const align = page.getByTestId('align-stage-align');
    await align.focus();
    await page.keyboard.press('ArrowRight');
    await expect(page.getByTestId('align-stage-review')).toBeFocused();
    await expect(page).toHaveURL(/stage=review/);
    await expect(page.getByTestId('align-review-empty')).toContainText('Nothing is waiting for review');
    await page.keyboard.press('End');
    await expect(page.getByTestId('align-stage-compile')).toBeFocused();
    await expect(page.getByTestId('align-validate-panel')).toBeVisible();
  });
});
