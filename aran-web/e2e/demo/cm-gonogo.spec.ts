import { test, expect, type Page, type Route } from '@playwright/test';
import { WorkbenchPage } from '../pages/WorkbenchPage';
import { openDemoSession } from './demoSession';

/**
 * UI Tier B0 — the CodeMirror 6 go/no-go, in the app; since UI Tier B1a, the regression check of
 * the editor that shipped on that verdict.
 *
 * The audit's spike proved in an isolated page that a CodeMirror editor satisfies
 * `WorkbenchPage`'s contract. B0 re-ran that contract
 * against the REAL workbench with the spike behind a flag; B1a made CodeMirror the only editor
 * (the worksheet, audit §4.3), and this spec keeps driving it through the REAL page object in
 * `e2e/pages/WorkbenchPage.ts`. Two sessions:
 *
 * - demo: the published demo identity on a `VITE_DEMO` dev server; `/api` is answered inside the
 *   SPA by the demo world, so the text that RAN is read back from the workbench's own history;
 * - stubbed: a non-demo identity, so every call goes through `api.ts`'s real `fetch` and the
 *   spec answers `/api` with `page.route` — the byte-exact request, a held (running) query, the
 *   no-schema state and real error bodies, none of which the demo world can produce. It answers
 *   only the calls it names; any other is a 500 and fails the test (D8).
 *
 * Every test is one contract item; the verdict table in the cmspike README maps to these titles
 * (item 13, "without the flag the textarea mounts", went with the flag and the textarea; item 10's
 * diagnostic is check-oql's now, which the demo world refuses only for a class the scenario lacks
 * (C6), so it runs stubbed with the engine's own error bodies).
 */

/**
 * The text of the last successful run, as the workbench recorded it (history: `saveHistory`). Since
 * UI Tier B1b history is kept per user and tenant (`aran:wb:history:<tenant>:<user>`, audit §4.3 S9)
 * and records failed runs too, so this reads the signed-in user's list and skips `status: 'error'`.
 */
async function lastRan(page: Page): Promise<string> {
  return page.evaluate(() => {
    const key = Object.keys(localStorage).find((k) => k.startsWith('aran:wb:history'));
    const entries = JSON.parse((key && localStorage.getItem(key)) || '[]') as Array<{ query: string; status?: string }>;
    return entries.find((e) => e.status !== 'error')?.query ?? '';
  });
}

/** The editor's document: CodeMirror renders one `.cm-line` per line; the placeholder is not text. */
async function editorText(page: Page): Promise<string> {
  return page.getByTestId('oql-editor').evaluate((content) =>
    Array.from(content.querySelectorAll(':scope > .cm-line'))
      .map((line) => {
        const copy = line.cloneNode(true) as HTMLElement;
        copy.querySelectorAll('.cm-placeholder').forEach((p) => p.remove());
        return copy.textContent ?? '';
      })
      .join('\n'),
  );
}

const completions = (page: Page) => page.locator('.cm-tooltip-autocomplete');

/** Opens the workbench through the real page object's own goto(); the editor is CodeMirror's. */
async function openCodeMirrorWorkbench(page: Page): Promise<WorkbenchPage> {
  const wb = new WorkbenchPage(page);
  await wb.goto();
  await expect(page.getByTestId('oql-editor')).toHaveClass(/cm-content/);
  return wb;
}

// Quotes with '' escapes, a quoted identifier, the hop brackets, a newline and a non-ASCII
// literal: everything a textarea never had to preserve and a contenteditable might not.
const TRICKY = "SELECT IPaper.title, Int_researchers.name\nFROM IPaper -[hasAuthor]-> Int_researchers\n"
  + "WHERE Int_researchers.name = 'O''Brien' AND IPaper.\"title\" = 'Müller ⟨x⟩'";

test.describe('demo session (the demo world answers /api in the browser)', () => {
  test.beforeEach(async ({ page }) => {
    await openDemoSession(page);
  });

  test('goto(): the page object reaches the CodeMirror editor, a named multi-line textbox', async ({ page }) => {
    await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await expect(editor).toBeVisible();
    await expect(editor).toHaveAttribute('role', 'textbox');
    await expect(editor).toHaveAttribute('aria-multiline', 'true');
    await expect(editor).toHaveAttribute('aria-label', 'OQL query');
    await expect(editor).toHaveAttribute('contenteditable', 'true');
    // The same element by role and name — what a screen reader announces.
    await expect(page.getByRole('textbox', { name: 'OQL query' })).toHaveAttribute('data-testid', 'oql-editor');
  });

  test('run(): fill() round-trips quotes, brackets, newlines and non-ASCII exactly, and settles on results', async ({ page }) => {
    const wb = await openCodeMirrorWorkbench(page);
    await wb.run(TRICKY);
    expect(await lastRan(page)).toBe(TRICKY);
    expect(await editorText(page)).toBe(TRICKY);
    expect(await wb.errorText()).toBeNull();
    expect((await wb.rows()).length).toBeGreaterThan(0);
  });

  test('run() twice: a second fill() replaces the document, never appends', async ({ page }) => {
    const wb = await openCodeMirrorWorkbench(page);
    await wb.run(TRICKY);
    const second = 'SELECT Int_researchers.name FROM Int_researchers';
    await wb.run(second);
    expect(await lastRan(page)).toBe(second);
    expect(await editorText(page)).toBe(second);
  });

  test('Escape: closes an open completion list, and is a no-op on the text either way', async ({ page }) => {
    await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill('SELECT IPaper.title FROM IPaper');
    await editor.press('Escape');
    expect(await editorText(page)).toBe('SELECT IPaper.title FROM IPaper');

    await editor.fill('');
    await editor.pressSequentially('SELECT IPaper.');
    await expect(completions(page)).toBeVisible();
    await editor.press('Escape');
    await expect(completions(page)).toBeHidden();
    expect(await editorText(page)).toBe('SELECT IPaper.');
  });

  test('typing key by key: Enter after a class name is a newline, never an accept (J5-F3)', async ({ page }) => {
    await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill('');
    await editor.pressSequentially('SELECT IPaper.title FROM IPaper');
    await editor.press('Enter');
    await editor.pressSequentially('WHERE IPaper.ye');
    await expect(completions(page)).toBeVisible(); // opened by itself, after `IPaper.`
    // The list is open and its highlight never moved: Enter is still a newline. Waited past
    // CodeMirror's 75 ms interactionDelay, inside which an Enter would type a newline anyway.
    await page.waitForTimeout(150);
    await editor.press('Enter');
    expect(await editorText(page)).toBe('SELECT IPaper.title FROM IPaper\nWHERE IPaper.ye\n');
    await page.getByTestId('oql-run').click();
    await expect(page.getByTestId('oql-results')).toBeVisible();
    expect(await lastRan(page)).toBe('SELECT IPaper.title FROM IPaper\nWHERE IPaper.ye\n');
  });

  test('Tab accepts against the current text; after moving the highlight, Enter accepts', async ({ page }) => {
    await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill('');
    await editor.pressSequentially('SELECT IPaper.ti');
    await expect(completions(page)).toBeVisible();
    // CodeMirror ignores an accept within 75 ms of the list opening (interactionDelay), so a key
    // pressed as the list appears types instead of accepting. A person is slower than that.
    await page.waitForTimeout(150);
    await editor.press('Tab');
    expect(await editorText(page)).toBe('SELECT IPaper.title');

    await editor.pressSequentially(', IPaper.ye');
    await expect(completions(page)).toBeVisible();
    await page.waitForTimeout(150);
    await editor.press('ArrowDown');
    await editor.press('Enter');
    expect(await editorText(page)).toBe('SELECT IPaper.title, IPaper.year');
  });

  test('after -[ the list offers the join properties leaving the class before it', async ({ page }) => {
    await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill('');
    await editor.pressSequentially('SELECT IPaper.title FROM IPaper -[');
    await expect(completions(page)).toBeVisible();
    await expect(completions(page).getByRole('option')).toHaveText([/hasAuthor/]);
  });

  test('a catalog gesture is one undoable edit at the caret: Ctrl+Z restores the typed text (R2)', async ({ page }) => {
    const wb = await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    const typed = 'SELECT IPaper.title FROM IPaper -[hasAuthor]-> ';
    await editor.fill(typed);
    await editor.press('End');
    // A double-click on a class writes its name at the caret — it never rewrites the query.
    await page.getByTestId('catalog-class-Int_researchers').dblclick();
    await expect.poll(() => editorText(page)).toBe(`${typed}Int_researchers`);

    await editor.press('Control+z');
    expect(await editorText(page)).toBe(typed);
    // Redo is Ctrl+Y here: CodeMirror picks its platform bindings from `navigator.platform`, which
    // openDemoSession pins to the Windows the 'Desktop Chrome' device claims (Ctrl+Shift+Z is
    // Linux's, and macOS's is ⌘⇧Z).
    await editor.press('Control+y');
    expect(await editorText(page)).toBe(`${typed}Int_researchers`);

    // The workbench's own state followed the edits: Run executes what the editor shows (R1).
    await page.getByTestId('oql-run').click();
    await expect(page.getByTestId('oql-results')).toBeVisible();
    expect(await lastRan(page)).toBe(`${typed}Int_researchers`);
    expect(await wb.errorText()).toBeNull();
  });

  test('keyboard: Ctrl+Enter runs; Tab with no list open leaves the editor (no keyboard trap)', async ({ page }) => {
    await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill('SELECT Int_researchers.name FROM Int_researchers');
    await editor.press('Control+Enter');
    await expect(page.getByTestId('oql-results')).toBeVisible();
    expect(await lastRan(page)).toBe('SELECT Int_researchers.name FROM Int_researchers');

    await editor.focus();
    await editor.press('Tab');
    expect(await page.evaluate(() => document.activeElement?.getAttribute('data-testid'))).not.toBe('oql-editor');
    expect(await editorText(page)).toBe('SELECT Int_researchers.name FROM Int_researchers');
  });

  test('SQL tier: its own buffer, relabelled, completing the catalog\'s tables; the OQL text survives the round trip', async ({ page }) => {
    const wb = await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill('SELECT IPaper.title FROM IPaper');
    await page.getByTestId('wb-lang-sql').click();
    await expect(editor).toHaveAttribute('aria-label', 'SQL query');
    // One buffer per tier (J5-F5): the SQL tier never runs the OQL text as SQL.
    expect(await editorText(page)).toBe('');

    await editor.pressSequentially('SELECT * FROM int_IP');
    await expect(completions(page)).toBeVisible();
    await expect(completions(page).getByRole('option', { name: /int_IPaper/ })).toBeVisible();
    await editor.press('Escape');
    await wb.run('SELECT * FROM int_IPaper');
    expect(await lastRan(page)).toBe('SELECT * FROM int_IPaper');

    await page.getByTestId('wb-lang-oql').click();
    await expect(editor).toHaveAttribute('aria-label', 'OQL query');
    expect(await editorText(page)).toBe('SELECT IPaper.title FROM IPaper');
  });

  test('IME: a composition commits its text once', async ({ page }) => {
    await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill("SELECT IPaper.title FROM IPaper WHERE IPaper.title = '");
    await editor.press('End');
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Input.imeSetComposition', { text: 'にほん', selectionStart: 3, selectionEnd: 3 });
    await cdp.send('Input.insertText', { text: '日本' });
    await editor.pressSequentially("'");
    expect(await editorText(page)).toBe("SELECT IPaper.title FROM IPaper WHERE IPaper.title = '日本'");
  });
});

test.describe('stubbed session (a non-demo identity; /api through the real fetch path)', () => {
  const PROBE = { username: 'probe', email: 'probe@example.com', name: 'Probe' };
  const ME = {
    userId: 'u-probe', subject: 'sub-probe', email: PROBE.email, displayName: 'Probe', createdAt: '2026-09-01T00:00:00Z',
    tenants: [{ tenantId: 't-probe', slug: 'probe', name: 'Probe Org', role: 'OWNER', joinedAt: '2026-09-01T00:00:00Z' }],
    features: { cubes: false },
  };

  type Invoke = { operation: string; parameters: Record<string, string> };

  /**
   * The other reads the shell and the workbench make on their own, each answered with what it
   * honestly is for this identity. Anything else is answered 500 and fails the test (D8): an
   * unanswered call is an error, never an empty list that reads as a result.
   */
  const KNOWN: Record<string, unknown> = {
    // Each project has a schema of its own, and the workbench reads the active project's: this
    // identity is in one project, which is chosen for it when the list loads.
    'GET /api/projects': [{ id: 'p-probe', tenantId: 't-probe', name: 'Probe', description: '', createdBy: 'u-probe', createdAt: '2026-09-01T00:00:00Z', color: '#336699', privacy: 'PRIVATE', status: 'ACTIVE' }],
    // The shell's jobs drawer polls the caller's jobs: a fresh identity has none.
    'GET /api/jobs': [],
    // The shell's licence banner (D7, J7-F12) reads the organization's licence: an active one, no banner.
    'GET /api/tenants/t-probe/license': { tenantId: 't-probe', mode: 'unlimited', plan: 'ENTERPRISE', status: 'ACTIVE', mutationsAllowed: true, maxUsers: 2147483647, currentUsers: 1, maxProjects: 2147483647, currentProjects: 0, maxStorageBytes: null, storageBytesEstimate: null, maxMonthlyEgressBytes: null, egressBytesInWindow: null, egressWindowDays: 30, features: ['AUDIT_LOG_EXPORT'], expiresAt: null },
    // The no-schema guide counts what is registered (§4.3 S2): an empty tenant, nothing promoted.
    'GET /api/dashboard/summary': {
      projects: 0, repositories: 0, datasets: 0, readyDatasets: 0,
      projectSchemas: [{ projectId: 'p-probe', activeSchemaVersion: null, draftSchemaVersion: null }], enrolledDatasets: 0, acceptedAlignments: 0, attention: [], attentionTotal: 0,
    },
  };
  let unexpected: string[] = [];
  test.beforeEach(() => { unexpected = []; });
  test.afterEach(() => {
    expect(unexpected, '/api calls this spec does not answer — add them to KNOWN if they are expected').toEqual([]);
  });

  /** Answers /api: `me`, the query engine through `engine`, the KNOWN reads — and fails anything else. */
  async function stubApi(page: Page, engine: (call: Invoke, route: Route) => Promise<void>): Promise<Invoke[]> {
    const calls: Invoke[] = [];
    await page.route('**/api/**', async (route) => {
      const url = new URL(route.request().url());
      if (url.pathname === '/api/me') return route.fulfill({ json: ME });
      if (url.pathname === '/api/operators/query-engine/invoke') {
        const call = route.request().postDataJSON() as Invoke;
        calls.push(call);
        return engine(call, route);
      }
      const known = `${route.request().method()} ${url.pathname}`;
      if (known in KNOWN) return route.fulfill({ json: KNOWN[known] });
      unexpected.push(known);
      return route.fulfill({
        status: 500,
        json: { title: 'Unanswered in the stubbed session', status: 500, detail: `cm-gonogo does not answer ${known}` },
      });
    });
    await openDemoSession(page, PROBE);
    return calls;
  }

  const ok = (data: Record<string, string>) => ({ json: { success: true, data } });
  const refused = (errorCode: string, errorMessage: string) => ({ status: 422, json: { success: false, errorCode, errorMessage } });
  const RESULT = JSON.stringify({ headers: ['x:title'], headerNames: ['title'], rows: [['A paper']], rowCount: 1, truncated: false, elapsedMs: 3 });
  const CATALOG = JSON.stringify({
    empty: false, schemaVersionId: 'v1', versionNumber: 1,
    classes: [{ iri: 'x:IPaper', name: 'IPaper', intView: 'int_IPaper', rowCount: 1, enforcedConstraintCount: 0, sources: [] }],
    joinProperties: [], objectProperties: [],
  });

  test('no schema promoted: editor visible, Run enabled, NO_SCHEMA as oql-error — and the server got the exact text', async ({ page }) => {
    const calls = await stubApi(page, async (call, route) => {
      if (call.operation === 'catalog') return route.fulfill(ok({}));
      return route.fulfill(refused('NO_SCHEMA', 'No active global schema. Promote a schema version first.'));
    });
    const wb = await openCodeMirrorWorkbench(page);
    await expect(page.getByTestId('oql-run')).toBeEnabled();
    await wb.run(TRICKY);
    expect(await wb.errorText()).toContain('No active global schema');
    await expect(page.getByTestId('oql-results')).toHaveCount(0);
    expect(calls.filter((c) => c.operation === 'run-oql').map((c) => c.parameters.oql)).toEqual([TRICKY]);
    // Every engine call names the project whose schema it reads.
    expect(new Set(calls.map((c) => c.parameters.projectId))).toEqual(new Set(['p-probe']));
  });

  test('a check-oql finding is advice: a squiggle and oql-diagnostic, never oql-error, and Run still sends the text (R1)', async ({ page }) => {
    const unknown = 'SELECT Paper.title FROM Paper';
    const calls = await stubApi(page, async (call, route) => {
      if (call.operation === 'catalog') return route.fulfill(ok({ catalog: CATALOG }));
      if (call.operation === 'check-oql') {
        return route.fulfill({
          status: 422,
          json: {
            success: false, errorCode: 'INVALID_OQL', errorMessage: 'Unknown class: Paper',
            data: { stage: 'plan', token: 'Paper', alternatives: '["IPaper"]' },
          },
        });
      }
      return route.fulfill(ok({ result: RESULT, sql: 'SELECT 1' }));
    });
    const wb = await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill(unknown);
    await expect(editor.locator('.oql-squiggle').first()).toHaveText('Paper');
    await expect(page.getByTestId('oql-diagnostic')).toContainText('Unknown class: Paper');
    await expect(page.getByTestId('oql-error')).toHaveCount(0);
    await expect(page.getByTestId('oql-run')).toBeEnabled();
    await wb.run(unknown);
    expect(calls.filter((c) => c.operation === 'run-oql').map((c) => c.parameters.oql)).toEqual([unknown]);
  });

  test('R4 over fetch: a running query shows neither testid; a failure after a success replaces the grid', async ({ page }) => {
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => { release = resolve; });
    let runs = 0;
    await stubApi(page, async (call, route) => {
      if (call.operation === 'catalog') return route.fulfill(ok({ catalog: CATALOG }));
      runs += 1;
      if (runs === 1) {
        await held;
        return route.fulfill(ok({ result: RESULT, sql: 'SELECT 1' }));
      }
      return route.fulfill(refused('INVALID_OQL', 'Expected literal at position 44, got the end of the query'));
    });
    const wb = await openCodeMirrorWorkbench(page);
    const editor = page.getByTestId('oql-editor');
    await editor.fill('SELECT IPaper.title FROM IPaper');
    await page.getByTestId('oql-run').click();
    await expect(page.getByTestId('oql-stop-waiting')).toBeVisible();
    await expect(page.getByTestId('oql-results')).toHaveCount(0);
    await expect(page.getByTestId('oql-error')).toHaveCount(0);
    release();
    await expect(page.getByTestId('oql-results')).toBeVisible();

    await wb.run('SELECT IPaper.title FROM IPaper WHERE IPaper.title =');
    expect(await wb.errorText()).toContain('Expected literal at position 44');
    await expect(page.getByTestId('oql-results')).toHaveCount(0);
  });
});
