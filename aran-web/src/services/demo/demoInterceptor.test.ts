import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Exercises the demo user's mocked backend through the real `api` client — not
 * `resolveDemoRequest` directly — so a regression that breaks the *wiring*
 * (http.ts forgetting to check `isDemoUser()`) fails a test here, not just a
 * manual click-through.
 *
 * `fetch` is stubbed to throw: every path this suite exercises must be fully
 * answered by the interceptor, never fall through to the network. That includes
 * a blocked write — rejecting is itself "fully answered"; only an unblocked
 * write reaching real `fetch` would be the regression this guards against.
 */

vi.mock('../keycloak', () => ({
  ensureFreshToken: vi.fn(async () => 'demo-token'),
  tokenParsed: () => ({ preferred_username: 'demo', email: 'demo@example.com' }),
}));

const { api } = await import('../api');
const { DEMO_DATASET, DEMO_PROJECT_ID, DEMO_TENANT_ID, DEMO_VIEWER_PROJECT_ID, GLOBAL_NS } = await import('./demoWorld');
const { DemoNotFoundError, DemoReadOnlyError, canChangeOwnPassword, isDemoUser } = await import('./demoInterceptor');
const { RECORDED_ACTIONS } = await import('../../lib/auditActions');
const { joinScoreTone } = await import('../../lib/joinScore');

beforeEach(() => {
  // Demo mode is a BUILD-time opt-in (VITE_DEMO), not merely an identity check — see
  // the gate suite at the bottom of this file. Every suite here exercises a bundle
  // that opted in.
  vi.stubEnv('VITE_DEMO', 'true');
  vi.stubGlobal('fetch', vi.fn(() => {
    throw new Error('demo user traffic must never reach fetch');
  }));
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('demo user — identity & dashboard', () => {
  it('resolves an identity scoped to the demo tenant', async () => {
    const me = await api.me();
    expect(me.subject).toBe('demo');
    expect(me.tenants).toHaveLength(1);
    expect(me.tenants[0].role).toBe('OWNER');
  });

  it('answers /me in the shape the app actually reads', async () => {
    // The mock returned `id` (never read) instead of `userId`, and memberships without
    // `slug`/`joinedAt` — a payload no backend would send, in a file the type checker
    // was not looking at.
    const me = await api.me();
    expect(me.userId).toBeTruthy();
    expect(me).not.toHaveProperty('id');
    expect(me.displayName).toBeTruthy();
    expect(Date.parse(me.createdAt)).not.toBeNaN();

    const tenant = me.tenants[0];
    expect(tenant.slug).toBeTruthy();
    expect(Date.parse(tenant.joinedAt)).not.toBeNaN();
  });

  it('answers the project-members read with ProjectMember rows, not tenant members', async () => {
    // The mock has to match `ProjectMemberResponse` — (userId, addedAt, role) — rather than the
    // email/name row it used to return, which is a different endpoint's shape.
    const members = await api.listProjectMembers(DEMO_PROJECT_ID);
    expect(members).toHaveLength(1);
    expect(members[0].userId).toBeTruthy();
    expect(Date.parse(members[0].addedAt)).not.toBeNaN();
    expect(['VIEWER', 'EDITOR', 'ADMIN']).toContain(members[0].role);
    expect(members[0]).not.toHaveProperty('email');
  });

  it('answers the license read with the meters TenantSelectView renders', async () => {
    // seatsUsed/seatsAllowed are not fields of LicenseSummary: the view renders
    // currentUsers/maxUsers and currentProjects/maxProjects, so the old payload showed
    // "undefined / undefined" and a NaN-width bar.
    const license = await api.getLicense(DEMO_TENANT_ID);
    expect(license.tenantId).toBe(DEMO_TENANT_ID);
    expect(license).not.toHaveProperty('seatsUsed');
    expect(license).not.toHaveProperty('seatsAllowed');
    for (const n of [license.currentUsers, license.maxUsers, license.currentProjects, license.maxProjects]) {
      expect(typeof n).toBe('number');
      expect(Number.isFinite(n)).toBe(true);
    }
    expect(license.currentUsers).toBeLessThanOrEqual(license.maxUsers);
    expect(typeof license.mutationsAllowed).toBe('boolean');
  });

  it('reports a populated dashboard, not an empty-state', async () => {
    const summary = await api.getDashboardSummary();
    expect(summary.datasets).toBeGreaterThan(0);
    expect(summary.enrolledDatasets).toBeGreaterThan(0);
    // Nothing waits on the demo user: an attention item here would be a claim about state that
    // the scenario does not have.
    expect(summary.attention).toEqual([]);
    expect(summary.attentionTotal).toBe(0);
  });

  it('shows only audit lines the product really records (J7-F1), with the names a reader needs', async () => {
    // The Activity header says compiles are not recorded; a demo feed with a "Compiled
    // integration" line contradicted it.
    const page = await api.listActivity({ limit: 15 });
    expect(page.events.length).toBeGreaterThan(0);
    expect(page.scope).toBe('TENANT');
    for (const line of page.events) {
      expect(Object.keys(RECORDED_ACTIONS)).toContain(line.action);
      expect(line.actorName).toBeTruthy();
    }
  });

  it('answers the Activity filters the real route answers: kind, person, project and dates', async () => {
    const promotes = await api.listActivity({ actions: ['schema.promoted'] });
    expect(promotes.events.map((e) => e.action)).toEqual(['schema.promoted']);
    expect((await api.listActivity({ actorId: 'nobody' })).events).toEqual([]);
    expect((await api.listActivity({ projectId: DEMO_PROJECT_ID })).events.length).toBeGreaterThan(0);
    const march = await api.listActivity({ from: '2030-01-01T00:00:00Z' });
    expect(march.events).toEqual([]);
    expect(march.hasMore).toBe(false);
  });
});

describe('demo user — the organization the simulation shows', () => {
  it('lists its members — the demo owner first — as many as the licence says it has — not a failed read', async () => {
    // C6 pinned one member; C5's activity log has the owner add Marta Ruiz to the organization, so
    // the composed scenario lists her too, and the licence counts the same list.
    const members = await api.listTenantMembers();
    expect(members.length).toBeGreaterThanOrEqual(1);
    expect(members[0]).toMatchObject({ userId: 'demo', email: 'demo@example.com', role: 'OWNER' });
    const license = await api.getLicense(DEMO_TENANT_ID);
    expect(members).toHaveLength(license.currentUsers);
    // Everyone the log says was added to the organization is a member.
    const added = (await api.listActivity({})).events
      .filter((e) => e.action === 'tenant.member.added').map((e) => e.subjectUserId);
    expect(members.map((m) => m.userId)).toEqual(expect.arrayContaining(added));
  });
});

describe('demo user — jobs', () => {
  it('answers the jobs list with no jobs, instead of an error in the top bar on every page', async () => {
    await expect(api.listJobs({ limit: 100 })).resolves.toEqual([]);
  });
});

describe('demo user — projects, repositories, datasets', () => {
  it('lists the project the demo user runs, then the one they only read, each with its handle', async () => {
    const projects = await api.listProjects();
    expect(projects.map((p) => [p.id, p.myRole])).toEqual([[DEMO_PROJECT_ID, 'ADMIN'], [DEMO_VIEWER_PROJECT_ID, 'VIEWER']]);
    expect(projects.every((p) => !!p.handle)).toBe(true);
  });

  it('keeps the read-only project apart: its own repository, model, versions and no products', async () => {
    const repos = await api.listRepositories(DEMO_VIEWER_PROJECT_ID);
    expect(repos.map((r) => r.name)).toEqual(['Trial Registry']);
    const datasets = await api.listDatasets(DEMO_VIEWER_PROJECT_ID, repos[0].id);
    expect(datasets.map((d) => d.name)).toEqual(['trials.csv']);
    expect((await api.listSchemaVersions(DEMO_VIEWER_PROJECT_ID)).map((v) => v.status)).toEqual(['ACTIVE', 'DRAFT']);
    expect(await api.listProducts(DEMO_VIEWER_PROJECT_ID)).toEqual([]);
  });

  it('lists three repositories, one per seminar source', async () => {
    const repos = await api.listRepositories(DEMO_PROJECT_ID);
    expect(repos.map((r) => r.name).sort()).toEqual([
      'ACM Digital Library', 'Researcher Profiles', 'Semantic Scholar',
    ]);
  });

  it('scopes datasets to the repository they were registered under', async () => {
    const repos = await api.listRepositories(DEMO_PROJECT_ID);
    const acm = repos.find((r) => r.name === 'ACM Digital Library')!;
    const datasets = await api.listDatasets(DEMO_PROJECT_ID, acm.id);
    expect(datasets).toHaveLength(1);
    expect(datasets[0].name).toBe('acm_papers.csv');
    // The list carries no profile — `Dataset.columns` was a wire field the backend never sent
    // (J2-F13). The Profile tab reads the stored profile from its own endpoint, which the demo
    // answers as the product does (J3-F21).
    expect('columns' in datasets[0]).toBe(false);
    const profiles = await api.listDatasetProfiles(DEMO_PROJECT_ID, acm.id, datasets[0].id);
    expect(profiles.groups[0].subject).toBe('SNAPSHOT');
    expect(profiles.groups[0].keyEvidence).toBe(true);
    expect(profiles.groups[0].columns.map((c) => c.columnName)).toContain('author_id');
  });

  it('answers the workspace-wide lists (J8-F2) with the per-project lists\' rows', async () => {
    const repos = await api.listVisibleRepositories();
    expect(repos).toEqual([
      ...await api.listRepositories(DEMO_PROJECT_ID), ...await api.listRepositories(DEMO_VIEWER_PROJECT_ID),
    ]);
    const datasets = await api.listVisibleDatasets();
    expect(datasets.map((d) => d.name).sort()).toEqual(
      (await Promise.all(repos.map((r) => api.listDatasets(r.projectId, r.id)))).flat().map((d) => d.name).sort(),
    );
  });

  it('answers the refresh policies with none: the demo datasets are uploads with no upstream', async () => {
    for (const repo of await api.listRepositories(DEMO_PROJECT_ID)) {
      expect(await api.listRefreshPolicies(DEMO_PROJECT_ID, repo.id)).toEqual([]);
    }
  });

  it('previews real-looking rows for a dataset', async () => {
    const preview = await api.previewDatasetById(DEMO_PROJECT_ID, 'repo-acm', DEMO_DATASET.acm);
    expect(preview.headers).toContain('title');
    expect(preview.rows.length).toBeGreaterThan(0);
  });
});

describe('demo user — integration model (Alignments)', () => {
  it('returns a bundle with a promoted baseline and a pending suggestion', async () => {
    const bundle = await api.getModel(DEMO_PROJECT_ID);
    expect(bundle.model.activeIntegrationRunId).not.toBeNull();
    expect(bundle.sources).toHaveLength(3);
    expect(bundle.mappings.some((m) => m.status === 'SUGGESTED')).toBe(true);
    expect(bundle.mappings.some((m) => m.kind === 'join' && m.status === 'ACCEPTED')).toBe(true);
    expect(bundle.constraints.length).toBeGreaterThan(0);
  });

  it('discovers a join candidate between ACM and Researcher Profiles', async () => {
    // The Alignments view's defaults: the 'exact' method, whose scale peaks near 0.5.
    const res = await api.invokeOperator('join-discovery', {
      operation: 'discover',
      parameters: { datasetIdA: DEMO_DATASET.acm, datasetIdB: DEMO_DATASET.researchers, threshold: '0.0', method: 'exact', strictness: '0.25' },
    });
    expect(res.success).toBe(true);
    const candidates = JSON.parse(res.data!.candidates);
    expect(candidates.length).toBeGreaterThan(1);
    expect([candidates[0].columnA, candidates[0].columnB]).toEqual(['author_id', 'researcher_id']);
    expect(joinScoreTone(candidates[0].score, 'exact')).toBe('strong');
    // The tour presents venue ↔ affiliation as the false positive a threshold filters out.
    expect(joinScoreTone(candidates[candidates.length - 1].score, 'exact')).toBe('weak');
  });

  it('honours the threshold and scores on the chosen method\'s scale (J3-F21)', async () => {
    const discover = async (method: string, threshold: string) => {
      const res = await api.invokeOperator('join-discovery', {
        operation: 'discover',
        parameters: { datasetIdA: DEMO_DATASET.acm, datasetIdB: DEMO_DATASET.researchers, threshold, method, strictness: '0.25' },
      });
      return JSON.parse(res.data!.candidates) as { columnA: string; score: number }[];
    };
    // A threshold above the weak pair drops it, exactly as the operator filters.
    expect((await discover('exact', '0.2')).map((c) => c.columnA)).toEqual(['author_id']);
    // The ML model scores on 0–1: the true join reads strong on its own bands.
    const ml = await discover('ml', '0');
    expect(joinScoreTone(ml[0].score, 'ml')).toBe('strong');
  });

  it('answers the Compile stage\'s check (it writes nothing), and keeps refusing what does (UI Tier C2)', async () => {
    const check = await api.validateModel(DEMO_PROJECT_ID);
    expect(check.status).toBe('ok');
    expect(check.integratedClasses.map((c) => c.name)).toEqual(['IPaper', 'Int_researchers']);
    expect(check.deferred).toEqual([]);
    await expect(api.keepJoinSuggestions(DEMO_PROJECT_ID, [])).rejects.toBeInstanceOf(DemoReadOnlyError);
  });

  it('says the demo cannot count a constraint\'s rows, rather than inventing a count (J4-F4)', async () => {
    const impact = await api.constraintImpact(DEMO_PROJECT_ID, 'urn:IPaper', 'citation_count >= 0');
    expect(impact.status).toBe('not-active');
  });
});

describe('demo user — schema versions', () => {
  it('shows a two-version history with the second active', async () => {
    const versions = await api.listSchemaVersions(DEMO_PROJECT_ID);
    expect(versions).toHaveLength(2);
    expect(versions.find((v) => v.status === 'ACTIVE')?.versionNumber).toBe(2);
  });

  it('diffs the two versions with a real added class', async () => {
    const diff = await api.diffSchemaVersions('v1', 'v2');
    expect(diff.addedClasses.length).toBeGreaterThan(0);
  });
});

describe('demo user — data products', () => {
  it('lists ready-to-preview products', async () => {
    const products = await api.listProducts(DEMO_PROJECT_ID);
    expect(products.length).toBeGreaterThanOrEqual(2);
    expect(products.every((p) => p.status === 'READY')).toBe(true);
  });

  it('previews rows for a product', async () => {
    const products = await api.listProducts(DEMO_PROJECT_ID);
    const preview = await api.previewProduct(DEMO_PROJECT_ID, products[0].id);
    expect(preview.rows.length).toBeGreaterThan(0);
  });
});

describe('demo user — query workbench reflects the actual query text', () => {
  it('returns different rows for different OQL queries instead of one static default', async () => {
    const byCountry = await api.runOql(
      DEMO_PROJECT_ID, "SELECT Int_researchers.country, AVG(Int_researchers.hIndex) FROM Int_researchers GROUP BY Int_researchers.country",
    );
    const joinUpc = await api.runOql(
      DEMO_PROJECT_ID, "SELECT IPaper.title, Int_researchers.name FROM IPaper -[hasAuthor]-> Int_researchers WHERE Int_researchers.affiliation = 'UPC'",
    );

    expect(byCountry.result.headerNames).toContain('country');
    expect(joinUpc.result.headerNames).toContain('name');
    // The pre-fix interceptor read `body.sql`/`body.oql` off the wrong object shape
    // and always fell through to one hardcoded default — this pins the fix.
    expect(byCountry.result.rows).not.toEqual(joinUpc.result.rows);
  });

  it('parses the query-engine catalog into two integrated classes with a join', async () => {
    const catalog = await api.queryEngineCatalog(DEMO_PROJECT_ID);
    expect(catalog.empty).toBe(false);
    expect(catalog.classes.map((c) => c.name).sort()).toEqual(['IPaper', 'Int_researchers']);
    expect(catalog.joinProperties).toHaveLength(1);
  });

  it('rewrite-oql\'s planShape fixture parses into the PlanShapeNode shape the plan view renders', async () => {
    // rewrite-oql's operator response is a Map<String,String>, so planShape reaches the
    // client JSON-encoded as a string (types.ts's OqlRewriteResult) — same as the real
    // backend, and the same defensive parse PlanTree does.
    const res = await api.rewriteOql(DEMO_PROJECT_ID, 'SELECT IPaper.title, Int_researchers.name FROM IPaper -[hasAuthor]-> Int_researchers');
    expect(res.planShape).toBeDefined();

    const shape = JSON.parse(res.planShape as string);
    expect(shape.kind).toBe('PROJECT');
    expect(shape.inputs).toHaveLength(1);
    expect(shape.inputs[0].kind).toBe('JOIN');
    expect(shape.inputs[0].inputs.map((n: { kind: string }) => n.kind)).toEqual(['SCAN', 'SCAN']);
    // consistent with the plain-text optimizedPlan returned alongside it.
    expect(res.optimizedPlan).toContain('EnumerableHashJoin');
    expect(res.planShapeText).toContain('JOIN[');
  });
});

describe('demo user — a simulation refuses the classes it does not have (J1-F5, UI-OD6)', () => {
  /** What a Run of this text rejects with: the ApiError the engine's own 422 would be. */
  async function refusedBy(call: () => Promise<unknown>) {
    const error = await call().then(() => null, (e: unknown) => e as Error & { kind: string; errorCode: string | null; problem: { data?: Record<string, string> } | null })
    expect(error, 'a refusal').not.toBeNull()
    return error!
  }

  it('refuses a misspelt class in the planner\'s own words, with the demo\'s classes as the alternatives', async () => {
    const run = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT IPapr.title FROM IPapr'))
    expect(run.message).toBe("Unknown class 'IPapr'. Available: IPaper, Int_researchers")
    expect(run.errorCode).toBe('INVALID_OQL')
    expect(run.kind).toBe('invalid')
    expect(run.problem?.data).toMatchObject({ stage: 'plan', token: 'IPapr' })
    expect(JSON.parse(run.problem?.data?.alternatives ?? '[]')).toEqual(['IPaper', 'Int_researchers'])
  });

  it('refuses it the same way when checked while typing and when explained', async () => {
    expect((await refusedBy(() => api.checkOql(DEMO_PROJECT_ID, 'SELECT * FROM IPapr'))).errorCode).toBe('INVALID_OQL')
    expect((await refusedBy(() => api.rewriteOql(DEMO_PROJECT_ID, 'SELECT * FROM IPapr'))).errorCode).toBe('INVALID_OQL')
  });

  it('refuses a class named after an arrow, and a lower-case class — the planner matches names exactly', async () => {
    const hop = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT * FROM IPaper -[hasAuthor]-> Researchers'))
    expect(hop.problem?.data?.token).toBe('Researchers')
    const lower = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT * FROM ipaper'))
    expect(lower.message).toContain("Unknown class 'ipaper'")
  });

  it('does not guess at properties: a half-typed one is a state the editor\'s own checks run in the demo', async () => {
    // e2e/demo/cm-gonogo.spec.ts (J5-F3) runs `WHERE IPaper.ye` — Enter after an identifier is a newline.
    await expect(api.runOql(DEMO_PROJECT_ID, 'SELECT IPaper.title FROM IPaper\nWHERE IPaper.ye\n')).resolves.toBeTruthy()
  });

  it('still answers every query the demo script walks, and one that names a class only in a string or after a `--`', async () => {
    for (const oql of [
      'SELECT IPaper.title FROM IPaper',
      'SELECT IPaper.title, Int_researchers.name FROM IPaper -[hasAuthor]-> Int_researchers',
      "SELECT Int_researchers.name FROM Int_researchers WHERE Int_researchers.affiliation = 'FROM Nowhere -> Elsewhere'",
      'SELECT IPaper.year, COUNT(IPaper.pid) AS papers FROM IPaper GROUP BY IPaper.year -- from Atlantis',
      'SELECT IPaper.* FROM IPaper',
      'SELECT "IPaper".title FROM "IPaper"',
    ]) {
      await expect(api.runOql(DEMO_PROJECT_ID, oql), oql).resolves.toBeTruthy()
    }
  });

  // C6 round 2 (J1-F5, review MAJOR): the audit's own example has no FROM at all — FROM is optional in
  // OQL — and a class is also named before every dot. The refusals below are the engine's, in its order
  // and its words: the lowering first (a class outside the FROM path), the planner after (an unknown class).
  it('refuses the audit\'s literal example: a misspelt class before a dot with no FROM at all', async () => {
    const run = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT IPapr.titel'))
    expect(run.message).toBe("Unknown class 'IPapr'. Available: IPaper, Int_researchers")
    expect(run.problem?.data).toMatchObject({ stage: 'plan', token: 'IPapr' })
  });

  it('refuses a misspelt class before a dot when FROM names a real one — the lowering\'s words, its scope as the alternatives', async () => {
    const run = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT IPapr.titel FROM IPaper'))
    expect(run.message).toBe("class 'IPapr' referenced in SELECT is not in FROM; known classes: [IPaper]")
    expect(run.errorCode).toBe('INVALID_OQL')
    expect(run.kind).toBe('invalid')
    expect(run.problem?.data).toMatchObject({ stage: 'lower', token: 'IPapr' })
    expect(JSON.parse(run.problem?.data?.alternatives ?? '[]')).toEqual(['IPaper'])
  });

  it.each([
    ['WHERE', 'SELECT IPaper.title FROM IPaper WHERE IPapr.year > 2000', "class 'IPapr' referenced in WHERE is not in FROM; known classes: [IPaper]"],
    ['GROUP BY', 'SELECT IPaper.year, COUNT(*) FROM IPaper GROUP BY IPapr.year', "class 'IPapr' referenced in GROUP BY is not in FROM; known classes: [IPaper]"],
    ['HAVING', 'SELECT IPaper.year FROM IPaper GROUP BY IPaper.year HAVING IPapr.year > 2000', "class 'IPapr' referenced in HAVING is not in FROM; known classes: [IPaper]"],
    ['HAVING aggregate', 'SELECT IPaper.year FROM IPaper GROUP BY IPaper.year HAVING SUM(IPapr.pid) > 2', "class 'IPapr' referenced in HAVING aggregate is not in FROM"],
    ['ORDER BY', 'SELECT IPaper.title FROM IPaper ORDER BY IPapr.title DESC', "class 'IPapr' in ORDER BY is not in FROM; known: [IPaper]"],
    ['an aggregate in SELECT', 'SELECT COUNT(IPapr.pid) FROM IPaper', "class 'IPapr' referenced in SELECT is not in FROM; known classes: [IPaper]"],
  ])('names the clause a misspelt class sits in: %s', async (_clause, oql, message) => {
    const run = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, oql))
    expect(run.message).toBe(message)
    expect(run.problem?.data).toMatchObject({ stage: 'lower', token: 'IPapr' })
  });

  it('refuses a class that exists but is not on the FROM path — the lowering does, whatever the catalog holds', async () => {
    const onePath = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT Int_researchers.name FROM IPaper'))
    expect(onePath.message).toBe("class 'Int_researchers' referenced in SELECT is not in FROM; known classes: [IPaper]")
    // With no FROM the primary class is the first one SELECT names, so a second class is outside it.
    const noFrom = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT IPaper.title, Int_researchers.name'))
    expect(noFrom.problem?.data).toMatchObject({ stage: 'lower', token: 'Int_researchers' })
    expect(JSON.parse(noFrom.problem?.data?.alternatives ?? '[]')).toEqual(['IPaper'])
  });

  it('reads the class before a dot as the engine does: quotes off, in check and explain too, an alias is not a class', async () => {
    const quoted = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT "IPapr".title FROM "IPaper"'))
    expect(quoted.problem?.data?.token).toBe('IPapr')
    expect((await refusedBy(() => api.checkOql(DEMO_PROJECT_ID, 'SELECT IPapr.titel'))).errorCode).toBe('INVALID_OQL')
    expect((await refusedBy(() => api.rewriteOql(DEMO_PROJECT_ID, 'SELECT IPapr.titel FROM IPaper'))).errorCode).toBe('INVALID_OQL')
    // OQL has no aliases. The engine refuses this at parse, at the trailing `p`; the demo mirrors no
    // parser, so it refuses it at the lowering instead — the same verdict, not the same stage or words
    // (demoOqlNames.ts, review 3 of C6).
    const alias = await refusedBy(() => api.runOql(DEMO_PROJECT_ID, 'SELECT p.nonsense FROM IPaper p'))
    expect(alias.problem?.data).toMatchObject({ stage: 'lower', token: 'p' })
  });

  it('does not read a class qualifier out of a string, after a `--`, a half-typed literal, or a property that is spelt like a keyword', async () => {
    for (const oql of [
      "SELECT Int_researchers.name FROM Int_researchers WHERE Int_researchers.affiliation = 'Dr. Nobody.x'",
      'SELECT IPaper.title FROM IPaper -- Nowhere.title',
      "SELECT IPaper.title FROM IPaper WHERE IPaper.title = 'half.typed",
      'SELECT IPaper.from, IPaper.order FROM IPaper ORDER BY IPaper.order DESC',
      'SELECT IPaper.title FROM IPaper WHERE IPaper.year > 1999.5',
      'SELECT "IPaper"."odd.name" FROM IPaper',
      'SELECT IPaper.',
      'SELECT IPaper.title FROM ',
    ]) {
      await expect(api.runOql(DEMO_PROJECT_ID, oql), oql).resolves.toBeTruthy()
    }
  });


  it('does not check the raw SQL tier, which is not OQL', async () => {
    await expect(api.runQuery(DEMO_PROJECT_ID, 'SELECT * FROM int_IPaper')).resolves.toBeTruthy()
  });

  it('reads as an unknown name in the failure card, with the span to underline and the suggestions', async () => {
    const { queryFailureOf } = await import('../../lib/queryFailure')
    const text = 'SELECT IPapr.title FROM IPapr'
    const failure = queryFailureOf(await refusedBy(() => api.runOql(DEMO_PROJECT_ID, text)), { text, lang: 'oql' }, 150)
    expect(failure.kind).toBe('unknown-name')
    expect(failure.alternatives).toEqual(['IPaper', 'Int_researchers'])
    expect(failure.span).not.toBeNull()
  });

  it('shows the same wrapper in the Plan view as in the Wrapper tab — no renames the wrapper does not contain (C6 review)', async () => {
    const bundle = await api.getModel(DEMO_PROJECT_ID)
    const res = await api.invokeOperator('query-engine', { operation: 'explain', parameters: { oql: 'SELECT IPaper.title FROM IPaper' } })
    const ddl = JSON.parse(res.data?.ddl ?? '[]') as string[]
    for (const source of bundle.sources) {
      const ds = source.datasetId.replace(/[^a-zA-Z0-9_]/g, '_') // Names.sqlName
      const view = ddl.find((statement) => statement.startsWith(`CREATE VIEW w_${ds}_`))
      expect(view, `a w_ view for ${source.datasetId}`).toBeDefined()
      // Whatever the Wrapper tab shows, with ${SNAPSHOT} bound to the dataset's src_ view.
      const wrapper = (source.wrapperSql ?? '').split('${SNAPSHOT}').join(`src_${ds}`)
      expect(view!.endsWith(` AS ${wrapper};`), `${view} should end with the Wrapper tab's text`).toBe(true)
    }
    // The renames sit one layer up, in the member's u_ view, so the int_ views still name every column.
    expect(ddl.some((statement) => statement.startsWith('CREATE VIEW u_ds_acm_IPaper AS SELECT paper_id AS pid'))).toBe(true)
    expect(ddl.find((statement) => statement.startsWith('CREATE VIEW int_IPaper'))).toContain('u_ds_acm_IPaper')
    // Every view the script reads is one it creates: no w_ view reads a src_ the script never made.
    const created = new Set(ddl.map((statement) => statement.match(/^CREATE VIEW (\S+)/)![1]))
    for (const statement of ddl) {
      for (const read of statement.match(/\b(?:src|w|u)_[A-Za-z0-9_]+/g) ?? []) {
        if (statement.startsWith(`CREATE VIEW ${read} `)) continue
        expect(created.has(read), `${read} is read by "${statement.slice(0, 60)}…" but never created`).toBe(true)
      }
    }
  });

  it('shows wrappers in the shape the validator accepts — a SELECT over ${SNAPSHOT}, never a read_* of its own', async () => {
    const bundle = await api.getModel(DEMO_PROJECT_ID)
    expect(bundle.sources.length).toBeGreaterThan(0)
    for (const source of bundle.sources) {
      expect(source.wrapperSql, source.datasetId).toMatch(/^SELECT .+ FROM \$\{SNAPSHOT\}/)
      expect(source.wrapperSql, source.datasetId).not.toMatch(/\bread_\w+\s*\(/i)
    }
  });
});

describe('demo user — Tier B backend fields (W-B1, W-B3, W-B4, W-B7) are answered, not dropped', () => {
  const JOIN = 'SELECT IPaper.title, Int_researchers.name FROM IPaper -[hasAuthor]-> Int_researchers'

  it('answers check-oql with typed columns, the classes read and their datasets', async () => {
    const res = await api.invokeOperator('query-engine', { operation: 'check-oql', parameters: { oql: JOIN } })

    expect(res.success).toBe(true)
    const columns = JSON.parse(res.data?.columns ?? '[]') as { name: string; typeName: string }[]
    expect(columns.length).toBeGreaterThan(0)
    expect(columns.every((c) => typeof c.typeName === 'string')).toBe(true)
    expect((JSON.parse(res.data?.classes ?? '[]') as { name: string }[]).map((c) => c.name))
      .toEqual(['IPaper', 'Int_researchers'])
    expect(JSON.parse(res.data?.datasetIds ?? '[]')).toEqual([DEMO_DATASET.acm, DEMO_DATASET.semantic, DEMO_DATASET.researchers])
  })

  it('types the catalog\'s columns, tiers its join and names each source\'s dataset', async () => {
    const catalog = await api.queryEngineCatalog(DEMO_PROJECT_ID)
    const ipaper = catalog.classes.find((c) => c.name === 'IPaper')!
    const acm = ipaper.sources.find((s) => s.datasetId === DEMO_DATASET.acm)!

    expect(acm.datasetName).toBe('acm_papers.csv')
    expect(acm.access).toBe('MATERIALIZED')
    expect(acm.dualAccess).toBe(false)
    expect(acm.columns.find((c) => c.globalName === 'year')?.sqlType).toBe('BIGINT')
    expect(catalog.joinProperties[0].tier).toBe('HYPOTHESIS')
  })

  it('run-oql carries typed columns aligned with its headers, and the relations it read', async () => {
    const { result } = await api.runOql(DEMO_PROJECT_ID, JOIN)

    // Named from the row type, as the engine names them: an OQL projection's local names.
    expect(result.columns?.map((c) => c.name)).toEqual(result.headers)
    expect(result.headers).toEqual(result.headerNames)
    expect(result.columns?.[0].name).not.toMatch(/^http:/)
    expect(result.scans?.map((s) => s.view)).toEqual(['int_IPaper', 'int_Int_researchers'])
  })

  it('run-oql carries a plan whose scans are the ones Sources read lists, and an undegraded planning account', async () => {
    const { result } = await api.runOql(DEMO_PROJECT_ID, JOIN)
    const leaves: string[] = []
    const walk = (n: { kind: string; detail: string; inputs: unknown[] }) => {
      if (n.kind === 'SCAN') leaves.push(n.detail.split(', access=')[0])
      n.inputs.forEach((c) => walk(c as typeof n))
    }
    walk(result.planShape!)
    expect(leaves).toEqual(result.scans?.map((s) => s.view))
    expect(result.planning?.degradation).toBe('NONE')
    expect(result.placement).toBeUndefined()
  })

  it('a star over one class answers under the properties\' local names, as the engine does', async () => {
    for (const oql of ['SELECT IPaper.* FROM IPaper', 'SELECT * FROM IPaper LIMIT 10']) {
      const { result } = await api.runOql(DEMO_PROJECT_ID, oql)

      expect(result.headers, oql).toEqual(['pid', 'title', 'year', 'authorId', 'venue', 'citation_count'])
      expect(result.headerNames, oql).toEqual(result.headers)
      expect(result.columns?.map((c) => c.name), oql).toEqual(result.headers)
    }
  })

  it('raw SQL over int_IPaper answers under the view\'s full property IRIs, as the engine does', async () => {
    const result = await api.runQuery(DEMO_PROJECT_ID, 'SELECT * FROM int_IPaper')

    expect(result.headers).toEqual(['pid', 'title', 'year', 'authorId', 'venue', 'citation_count'].map((n) => `${GLOBAL_NS}${n}`))
    expect(result.headerNames).toEqual(['pid', 'title', 'year', 'authorId', 'venue', 'citation_count'])
  })

  it('raw SQL run carries neither — the real engine has no planner to ask', async () => {
    const result = await api.runQuery(DEMO_PROJECT_ID, 'SELECT * FROM int_IPaper')

    expect(result.columns).toBeUndefined()
    expect(result.scans).toBeUndefined()
  })
})

describe('demo user — saved worksheets (W-B9)', () => {
  it('lists none, in the demo project or any other a browser remembers', async () => {
    await expect(api.listWorksheets(DEMO_PROJECT_ID)).resolves.toEqual([]);
    await expect(api.listWorksheets('another-project')).resolves.toEqual([]);
  });

  it('answers reading one as a modelled 404 — a link or a stale binding unbinds, nothing reaches the network', async () => {
    for (const project of [DEMO_PROJECT_ID, 'another-project']) {
      const read = api.getWorksheet(project, 'w-1');
      await expect(read).rejects.toBeInstanceOf(DemoNotFoundError);
      await expect(read).rejects.toMatchObject({ kind: 'not-found', status: 404 });
    }
  });

  it('refuses saving one as the read-only write it is', async () => {
    await expect(api.createWorksheet(DEMO_PROJECT_ID, { title: 'x', tabs: [] })).rejects.toBeInstanceOf(DemoReadOnlyError);
  });
});

describe('demo user — read-only enforcement', () => {
  const productId = 'prod-demo-1';

  it.each<[string, () => Promise<unknown>]>([
    ['create a project', () => api.createProject('New project', 'desc')],
    ['create a repository', () => api.createRepository(DEMO_PROJECT_ID, { name: 'x', type: 'FILE_SYSTEM' } as never)],
    ['test a repository connection', () => api.testConnection(DEMO_PROJECT_ID, {} as never)],
    ['delete a repository', () => api.deleteRepository(DEMO_PROJECT_ID, 'repo-acm')],
    ['register a dataset by file', () => api.createDatasetWithFile(DEMO_PROJECT_ID, 'repo-acm', { name: 'x', description: 'y' }, new File(['a,b'], 'x.csv'))],
    ['update a dataset', () => api.updateDataset(DEMO_PROJECT_ID, 'repo-acm', DEMO_DATASET.acm, { name: 'x', description: 'y', displayLabel: null })],
    ['delete a dataset', () => api.deleteDataset(DEMO_PROJECT_ID, 'repo-acm', DEMO_DATASET.acm)],
    ['apply a held new version', () => api.applyPendingVersion(DEMO_PROJECT_ID, 'repo-acm', DEMO_DATASET.acm)],
    ['discard a held new version', () => api.discardPendingVersion(DEMO_PROJECT_ID, 'repo-acm', DEMO_DATASET.acm)],
    ['upload a new version', () => api.uploadDatasetVersion(DEMO_PROJECT_ID, 'repo-acm', DEMO_DATASET.acm, new File(['a,b'], 'x.csv'))],
    ['bootstrap (re-profile a source)', () => api.bootstrapDataset(DEMO_DATASET.acm)],
    ['profile a dataset', () => api.invokeOperator('profiling', { operation: 'profile', parameters: { snapshotId: 'snap-acm-1' } }).then((r) => { if (!r.success) throw new Error(r.errorMessage); })],
    ['add a model source', () => api.addModelSource(DEMO_PROJECT_ID, DEMO_DATASET.acm)],
    ['add a mapping', () => api.addMapping(DEMO_PROJECT_ID, { kind: 'datatype', sourceIri: 'a', targetIri: 'b' })],
    ['request new suggestions', () => api.suggestMappings(DEMO_PROJECT_ID, DEMO_DATASET.acm, DEMO_DATASET.researchers)],
    ['compile the integration model', () => api.compileModel(DEMO_PROJECT_ID)],
    ['incrementally integrate a source', () => api.incrementalIntegrate(DEMO_PROJECT_ID, DEMO_DATASET.acm)],
    ['promote a model run', () => api.promoteModelRun(DEMO_PROJECT_ID, 'run-demo-1')],
    ['add a constraint', () => api.addConstraint(DEMO_PROJECT_ID, { classIri: 'x', expression: 'y' })],
    ['discover constraints for a class', () => api.discoverConstraints(DEMO_PROJECT_ID, { datasetId: DEMO_DATASET.acm, classIri: 'x' })],
    ['roll back a schema version', () => api.rollbackSchemaVersion('v1')],
    ['create a data product', () => api.createProduct(DEMO_PROJECT_ID, { name: 'x', oql: 'SELECT 1' })],
    ['delete a data product', () => api.deleteProduct(DEMO_PROJECT_ID, productId)],
    ['materialize a data product', () => api.materializeProduct(DEMO_PROJECT_ID, productId)],
  ])('blocks an attempt to %s', async (_label, attempt) => {
    await expect(attempt()).rejects.toBeInstanceOf(DemoReadOnlyError);
  });

  it('never lets a job-creating call return a jobId to subscribe to', async () => {
    // If this ever regresses back to "fake success", jobEvents would be handed a
    // real-shaped jobId and poll/stream against a job that was never created.
    await expect(api.compileModel(DEMO_PROJECT_ID)).rejects.toThrow();
  });
});

describe('demo mode is a build-time opt-in, not just an identity', () => {
  // The interceptor ships in every bundle. Identity alone as the gate meant a real
  // customer who happened to be named `demo` (or reachable at demo@example.com) had
  // their own tenant replaced by this fabricated world — reads answered from fixtures,
  // writes refused as "read-only demo". VITE_DEMO is compiled in, so a bundle built
  // without it cannot enter demo mode for anyone.
  it('is off for the demo identity when VITE_DEMO is unset', () => {
    vi.stubEnv('VITE_DEMO', '');
    expect(isDemoUser()).toBe(false);
  });

  it('is off when VITE_DEMO is anything other than the string "true"', () => {
    for (const value of ['false', '1', 'yes', 'TRUE']) {
      vi.stubEnv('VITE_DEMO', value);
      expect(isDemoUser()).toBe(false);
    }
  });

  it('is on only when the build opted in AND the identity matches', () => {
    vi.stubEnv('VITE_DEMO', 'true');
    expect(isDemoUser()).toBe(true);
  });

  it('never offers the shared demo account "Change password" — one visitor would lock out the rest', () => {
    vi.stubEnv('VITE_DEMO', 'true');
    expect(canChangeOwnPassword()).toBe(false);
    vi.stubEnv('VITE_DEMO', '');
    expect(canChangeOwnPassword()).toBe(true);
  });

  it('sends a demo-named user of a non-demo build to the real backend', async () => {
    vi.stubEnv('VITE_DEMO', '');
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ userId: 'real-user', tenants: [] }), {
      status: 200, headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    const me = await api.me();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(me.userId).toBe('real-user');
  });
});
