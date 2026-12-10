import type { Download, Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';

export class WorkbenchPage {
  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    // The route is /oql, not /workbench. App.tsx's catch-all redirects anything
    // unmatched to /dashboard, so a wrong path here does not 404 — it silently
    // lands on another page and every locator then fails as "not found".
    await this.page.goto('/oql');
    // Since UI Tier B1a `oql-editor` is CodeMirror's `.cm-content` (a contenteditable named
    // "OQL query"), loaded as its own chunk — this visibility wait is also the wait for that chunk.
    // It is visible with or without a promoted schema (audit §4.1 correction 1).
    await expect(this.page.getByTestId('oql-editor')).toBeVisible();
  }

  /**
   * Fills `oql` and runs it, waiting for the query to settle — a result grid
   * or a visible error, and never neither. This cannot resolve against STALE
   * content left over from a previous run: the result pane shows a spinner and
   * neither testid the instant Run is clicked (rule R4, the worksheet's per-tab
   * run state — `lib/worksheetRuns.ts`), so the two testids are actually absent
   * from the DOM for the duration of this query, not just hidden.
   *
   * `fill()` works on CodeMirror's contenteditable exactly as it did on the
   * textarea (UI Tier B0's go/no-go: byte-exact, and a second fill replaces);
   * `inputValue()`/`toHaveValue()` do not, which is why nothing here reads the
   * editor's text back.
   *
   * The settle wait counts matches instead of asserting one is visible. It used to be forced:
   * after a SUCCESSFUL query was followed by a FAILING one, both testids were in the DOM at once
   * (the old grid rendered under the new banner), and `results.or(error)` resolving to two
   * elements fails the whole wait on a strict-mode violation. Since the UI audit's rule R4
   * (2026-09-25, J5-F1) a failure replaces the result — `ResultPanel` never renders the grid
   * beside an error — so the count is kept as defence rather than as a workaround.
   */
  async run(oql: string): Promise<void> {
    const editor = this.page.getByTestId('oql-editor');
    await editor.fill(oql);
    // History (J5-F3, 2026-09-25): the textarea's popup opened for whatever identifier sat at the
    // caret and covered Run, and Playwright's click retry fought it for the whole test timeout.
    // CodeMirror's list opens by itself only after `Class.` or `-[`, which no complete query ends
    // with, so this Escape is defence, not a workaround: the editor's own dismissal, a no-op when
    // nothing is open, and never an edit.
    await editor.press('Escape');
    await this.page.getByTestId('oql-run').click();
    const settled = this.page.getByTestId('oql-results').or(this.page.getByTestId('oql-error'));
    await expect(async () => {
      expect(await settled.count(), 'query has not settled — neither results nor an error').toBeGreaterThan(0);
    }).toPass({ timeout: 120_000 });
  }

  /**
   * Throws, naming the error, if the workbench is currently showing one.
   *
   * History: written for a product gap that is now closed — after `goodQuery; badQuery` the grid
   * used to keep rendering the FIRST query's rows under the new error banner. Since rule R4
   * (J5-F1, 2026-09-25) a failure replaces the result, and since the worksheet (B1a) the error is a
   * card in the grid's place. The check stays: `rows()`/`column()` must never hand back rows as if
   * they belonged to a query that failed, whatever the view does next.
   */
  private async refuseIfErrored(): Promise<void> {
    const err = this.page.getByTestId('oql-error');
    if (await err.isVisible()) {
      throw new Error(`workbench is showing an error, not results: ${(await err.innerText()).trim()}`);
    }
  }

  /**
   * The grid, on screen. Since the worksheet's result pane (UI Tier B1b, audit §4.3 S4) the grid is
   * one of four tabs — Results | Chart | Plan | Sources read — and only the open tab is mounted, so
   * after `planNodes()` (which opens Plan) the grid is not in the DOM. This selects the Results tab
   * when the grid is not visible, which is the one page-object change audit §4.5 lists: it keeps
   * `v32:277→289` (`planScans()` then `column('title')`) working with no spec change.
   */
  private async results() {
    const table = this.page.getByTestId('oql-results');
    if (!(await table.isVisible())) {
      const tab = this.page.getByTestId('oql-tab-results');
      if (await tab.isVisible()) await tab.click();
    }
    await expect(table).toBeVisible();
    return table;
  }

  /** Body rows as text, excluding the header. Throws if the panel shows an error instead. */
  async rows(): Promise<string[][]> {
    await this.refuseIfErrored();
    const table = await this.results();
    return table.locator('tbody tr').evaluateAll((trs) =>
      trs.map((tr) => Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim() ?? '')),
    );
  }

  /**
   * One column's values, by its header name (`QueryRunResult.headerNames` —
   * the local-name display form ResultTable renders into `<th>`, not the
   * full property IRI). Throws, naming the columns that DO exist, rather
   * than returning `[]` for a typo'd or missing name — see DatasetsPage's
   * `TableResult.column` for the same contract. Also throws if the panel
   * shows an error instead of results (see `refuseIfErrored`).
   *
   * Reads only each `<th>`'s own first text node, not its full `textContent`:
   * `ResultTable.tsx` renders `{col}<span class="th-sort-icon">⇅</span>` — a
   * REAL sibling text node holding a sort-direction glyph, not CSS-generated
   * content or `aria-hidden`, so `allTextContents()` on `thead th` returns
   * "title⇅", not "title". `.trim()` alone cannot fix this: the glyph is
   * adjacent to the label with no whitespace between them. Discovered here
   * because this is the first spec to read a real `column()` result from a
   * successful workbench query — `workbench-contract.spec.ts` only exercises
   * the error path, and `a1-single-csv.spec.ts` reads a different table
   * component (`DatasetsPage`'s own result table, not `ResultTable`).
   */
  async column(name: string): Promise<string[]> {
    await this.refuseIfErrored();
    const table = await this.results();
    const headers = await table.locator('thead th').evaluateAll((ths) =>
      ths.map((th) => {
        const label = Array.from(th.childNodes).find((n) => n.nodeType === Node.TEXT_NODE);
        return (label?.textContent ?? '').trim();
      }),
    );
    const idx = headers.indexOf(name);
    if (idx < 0) {
      throw new Error(`column "${name}" not found; available columns: ${headers.join(', ')}`);
    }
    return table.locator('tbody tr').evaluateAll(
      (trs, i) => trs.map((tr) => Array.from(tr.querySelectorAll('td'))[i]?.textContent?.trim() ?? ''),
      idx,
    );
  }

  /**
   * The whole result, one record per row keyed by header, read in ONE pass so a cell can never
   * be paired with another row's (F22b faked a broken join by zipping separately-read columns).
   * Headers are read the way `column()` reads them — the `<th>`'s own text node, without the
   * sort glyph. A NULL cell reads as `∅`, which is what `ResultTable` renders for it.
   */
  async records(): Promise<Array<Record<string, string>>> {
    await this.refuseIfErrored();
    const table = await this.results();
    return table.evaluate((t) => {
      const headers = Array.from(t.querySelectorAll('thead th')).map((th) => {
        const label = Array.from(th.childNodes).find((n) => n.nodeType === Node.TEXT_NODE);
        return (label?.textContent ?? '').trim();
      });
      return Array.from(t.querySelectorAll('tbody tr')).map((tr) => {
        const cells = Array.from(tr.querySelectorAll('td')).map((td) => td.textContent?.trim() ?? '');
        return Object.fromEntries(headers.map((h, i) => [h, cells[i] ?? '']));
      });
    });
  }

  /**
   * The class names actually present in the catalog, so a spec can assert
   * against the real thing instead of guessing one. Read off the `data-testid`
   * attribute itself (`catalog-class-${name}`), NOT the button's `innerText`
   * — the button also renders a selection chevron, an "in query" badge, a row
   * count and a source count with no separators between them, so its text
   * content is not reliably parseable back into a bare class name.
   *
   * R6: an integrated class's OQL name is minted from the alignment LABEL,
   * not the dataset name — except a class reached only via a JOIN alignment,
   * which is auto-promoted as `Int_<sourceClassLocalName>`. Specs must
   * discover names here rather than hardcode a guess.
   */
  async catalogClassNames(): Promise<string[]> {
    const testIds = await this.page
      .locator('[data-testid^="catalog-class-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
    return testIds.map((id) => id.replace(/^catalog-class-/, ''));
  }

  /**
   * The relationships the catalog exposes — `MappingCatalog`'s JOIN properties and
   * its OBJECT properties, both of which `SchemaList` renders straight from the
   * catalog, one `catalog-rel-<name>` row each.
   *
   * This is the only place an integrated OBJECT property is user-visible at all: it
   * is not a class (so `catalogClassNames()` cannot see it), and `OqlPlanner` indexes
   * JOIN properties only (`OqlPlanner:54`), so no OQL query can name one either. B4's
   * whole claim — two nested-JSON object properties become ONE integrated
   * relationship — is observable here and nowhere else.
   *
   * Read off attributes rather than text for the same reason `catalogClassNames()`
   * does: the rendered row interleaves the name, an arrow and the domain→range path
   * with no separators that survive `innerText`.
   */
  async catalogRelationships(): Promise<Array<{ name: string; from: string; to: string }>> {
    return this.page.locator('[data-testid^="catalog-rel-"]').evaluateAll((els) =>
      els.map((el) => ({
        name: (el.getAttribute('data-testid') ?? '').replace(/^catalog-rel-/, ''),
        from: el.getAttribute('data-from') ?? '',
        to: el.getAttribute('data-to') ?? '',
      })),
    );
  }

  /**
   * Waits until the catalog has classes, RELOADING between attempts.
   *
   * The reload is the point, not impatience. When this was written (F15) the
   * workbench fetched the catalog once on mount and sent a failure to
   * `console.error`, so one transient failure left it empty for the visit. It
   * now shows `catalog-error` with a retry and refetches when the tab regains
   * focus — but a catalog that loaded EMPTY (a promote still landing) is not an
   * error, and nothing refetches it on a timer, so reloading stays the one
   * thing that reliably re-asks.
   *
   * Returns the class names, so callers can discover the real ones (R6) rather
   * than hardcode a guess.
   */
  async waitForCatalogClasses(timeoutMs = 120_000): Promise<string[]> {
    let names: string[] = [];
    await expect(async () => {
      names = await this.catalogClassNames();
      if (names.length === 0) {
        await this.goto();
        names = await this.catalogClassNames();
      }
      expect(names.length, 'catalog still has no classes after reload').toBeGreaterThan(0);
    }).toPass({ timeout: timeoutMs });
    return names;
  }

  /**
   * The optimized plan's structured shape, as the Plan tab renders it — one entry per
   * `PlanShape.Node` in pre-order (parent before its inputs), which is the order
   * `PlanShapeNodeView` emits them in the DOM.
   *
   * The tree is on the result pane's Plan tab, whose button keeps the old profiler toggle's id
   * (`oql-profiler`, audit §4.5) and which is never the tab a run lands on, so this clicks it if
   * the tree is not already showing rather than assuming a previous call left it open. Since the
   * Plan tab replaces the grid on screen, `rows()`/`column()`/`records()` select Results again. `kind`/`detail` are read off `data-kind`/`data-detail` because the rendered
   * head interleaves the kind chip, the detail text, an access chip and a toggle glyph with no
   * separators that survive `innerText` — the same reason `catalogClassNames()` reads an
   * attribute. `e2eContract.test.tsx` pins both attributes.
   *
   * Only the OPTIMIZED view is structured; the logical view is plain text by design (see
   * `PlanTree`), so this always reads the optimized plan and never has to choose.
   */
  async planNodes(): Promise<Array<{ kind: string; detail: string }>> {
    await this.refuseIfErrored();
    const tree = this.page.getByTestId('oql-plan-tree');
    if (!(await tree.isVisible())) {
      await this.page.getByTestId('oql-profiler').click();
    }
    await expect(tree).toBeVisible({ timeout: 30_000 });
    return tree.getByTestId('plan-node').evaluateAll((els) =>
      els.map((el) => ({
        kind: el.getAttribute('data-kind') ?? '',
        detail: el.getAttribute('data-detail') ?? '',
      })),
    );
  }

  /**
   * The plan's leaf scans — what the query actually reads. `u_<dataset>_<class>` is a source
   * member view (the opaque wrapper path), `int_<class>` a whole integrated class, and
   * `src_<dataset>` the raw snapshot relation an EXPANDED wrapper would bottom out in
   * (V32). Order follows `planNodes()`.
   */
  async planScans(): Promise<string[]> {
    const nodes = await this.planNodes();
    // `data-detail` is always just the table: `PlanShape` appends ", access=MODE" to a scan's
    // detail, and `PlanTree` splits that back out into its own attribute and chip before
    // rendering (pinned by e2eContract.test.tsx), so nothing here has to know about it.
    return nodes.filter((n) => n.kind === 'SCAN').map((n) => n.detail);
  }

  async errorText(): Promise<string | null> {
    const err = this.page.getByTestId('oql-error');
    return (await err.isVisible()) ? (await err.innerText()).trim() : null;
  }

  // ── The worksheet (UI Tier B1b, audit §4.3): additive, for q1–q4 ───────────────────────────

  /**
   * Replace the editor's text WITHOUT running it — an analyst editing the next question while the
   * last answer is still on screen (R3's whole premise). `fill()` on CodeMirror's contenteditable
   * replaces the document in one input (UI Tier B0's go/no-go).
   */
  async fill(text: string): Promise<void> {
    await this.page.getByTestId('oql-editor').fill(text);
    await this.page.getByTestId('oql-editor').press('Escape');
  }

  /**
   * The editor's text as the document holds it, line by line. Read off CodeMirror's line elements
   * (minus its placeholder) because `inputValue()` does not work on a contenteditable.
   */
  async editorText(): Promise<string> {
    return this.page.getByTestId('oql-editor').evaluate((el) =>
      Array.from(el.querySelectorAll('.cm-line')).map((line) =>
        Array.from(line.childNodes)
          .filter((n) => !(n instanceof Element && n.classList.contains('cm-placeholder')))
          .map((n) => n.textContent ?? '')
          .join(''),
      ).join('\n'),
    );
  }

  /** Switch the tab's tier. Each tier is its own buffer (J5-F5): switching never converts text. */
  async setLang(lang: 'oql' | 'sql'): Promise<void> {
    await this.page.getByTestId(`wb-lang-${lang}`).click();
    await expect(this.page.getByTestId(`wb-lang-${lang}`)).toHaveAttribute('aria-pressed', 'true');
  }

  /** The result pane's `data-state` (idle | running | ok | error | stale | stopped), not its copy. */
  async resultState(): Promise<string | null> {
    return this.page.locator('.result[data-state]').getAttribute('data-state');
  }

  /** The stale banner: the editor no longer holds the query that produced the result (R3). */
  staleBanner(): Locator {
    return this.page.getByTestId('oql-stale');
  }

  /** Open one of the result pane's tabs. */
  async openResultTab(tab: 'results' | 'chart' | 'plan' | 'sources'): Promise<void> {
    const id = { results: 'oql-tab-results', chart: 'oql-tab-chart', plan: 'oql-profiler', sources: 'oql-tab-sources' }[tab];
    await this.page.getByTestId(id).click();
    await expect(this.page.getByTestId(id)).toHaveAttribute('aria-selected', 'true');
  }

  /**
   * "Sources read" (audit §4.3 S6): one entry per dataset the plan read — its name and the
   * engine's access word off attributes (`MATERIALIZED` | `FEDERATED` | `MIXED`), the chip the
   * user reads (Snapshot | Live | Mixed) and the placement reason as the server worded it, or
   * null when no placement choice was made for that dataset.
   */
  async sourcesRead(): Promise<Array<{ dataset: string; access: string; chip: string; reason: string | null }>> {
    await this.refuseIfErrored();
    await this.openResultTab('sources');
    const table = this.page.getByTestId('oql-sources');
    await expect(table).toBeVisible();
    return table.getByTestId('oql-source-row').evaluateAll((rows) =>
      rows.map((row) => ({
        dataset: row.getAttribute('data-dataset') ?? '',
        access: row.getAttribute('data-access') ?? '',
        chip: row.querySelector('[data-testid="oql-source-access"]')?.textContent?.trim() ?? '',
        reason: row.querySelector('[data-testid="oql-source-reason"]')?.textContent?.trim() ?? null,
      })),
    );
  }

  /**
   * The failure card's kind (`data-kind`), code, "line L, column C", the engine's words and, for a
   * refused SQL habit, the hint on its own line.
   */
  async errorCard(): Promise<{ kind: string; errorCode: string | null; location: string | null; message: string; hint: string | null }> {
    const card = this.page.getByTestId('oql-error');
    await expect(card).toBeVisible();
    const location = card.getByTestId('oql-error-location');
    const hint = card.getByTestId('oql-error-hint');
    return {
      kind: (await card.getAttribute('data-kind')) ?? '',
      errorCode: await card.getAttribute('data-error-code'),
      location: (await location.count()) > 0 ? (await location.innerText()).trim() : null,
      message: (await card.getByTestId('oql-error-message').innerText()).trim(),
      hint: (await hint.count()) > 0 ? (await hint.innerText()).trim() : null,
    };
  }

  /** Accept a did-you-mean on the failure card: one edit to the editor's text, not a run. */
  async acceptSuggestion(name: string): Promise<void> {
    await this.page.getByTestId('oql-error').getByTestId('oql-error-fix').filter({ hasText: name }).click();
  }

  /**
   * Export every row of the result on screen as CSV and wait for the file. Returns the download
   * and the notice the page shows after it ("Downloaded N rows as CSV.", from `X-Aran-Row-Count`).
   */
  async exportAllCsv(): Promise<{ download: Download; notice: string }> {
    await this.page.getByTestId('oql-export').click();
    const [download] = await Promise.all([
      this.page.waitForEvent('download'),
      this.page.getByTestId('oql-export-all').click(),
    ]);
    const notice = this.page.getByTestId('oql-export-notice');
    await expect(notice).toBeVisible({ timeout: 60_000 });
    return { download, notice: (await notice.innerText()).trim() };
  }

  /** Explain the editor's text: the plan (OQL) or the view definitions (SQL), never a run. */
  async explain(): Promise<string> {
    await this.page.getByTestId('oql-explain-button').click();
    const explained = this.page.getByTestId('oql-explain');
    await expect(explained).toBeVisible({ timeout: 120_000 });
    return (await explained.innerText()).trim();
  }

  /** The SQL tier's source tables, off `catalog-source-<name>` ids (shown in the SQL tier only). */
  async sourceTableNames(): Promise<string[]> {
    const ids = await this.page.locator('[data-testid^="catalog-source-"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-testid') ?? ''));
    return ids.map((id) => id.replace(/^catalog-source-/, ''));
  }

  /** History entries, newest first: tier, how the run ended, and the first line of the text. */
  async historyEntries(): Promise<Array<{ lang: string; status: string | null; text: string }>> {
    await this.page.getByTestId('wb-side-tab-history').click();
    return this.page.getByTestId('wb-history-entry').evaluateAll((els) =>
      els.map((el) => ({
        lang: el.getAttribute('data-lang') ?? '',
        status: el.getAttribute('data-status'),
        text: el.getAttribute('title') ?? '',
      })),
    );
  }

  // ── Saved worksheets (UI Tier B3, audit §4.3 S9, W-B9): additive, for q5 ──────────────────

  /**
   * Show the side panel's Worksheets tab — through the rail when the window starts the panel
   * collapsed (below 1280 px), else its own tab.
   */
  async openWorksheets(): Promise<void> {
    const pane = this.page.getByTestId('wb-worksheets');
    if (await pane.isVisible()) return;
    const tab = this.page.getByTestId('wb-side-tab-worksheets');
    if (await tab.isVisible()) await tab.click();
    else await this.page.getByTestId('wb-rail-worksheets').click();
    await expect(pane).toBeVisible();
  }

  /**
   * The worksheet on screen, off attributes: `scratch` (never saved), `saved`, `changed` (unsaved
   * edits since the last save) or `readonly` (another member's) — and the name it is saved under.
   */
  async worksheet(): Promise<{ state: string; title: string }> {
    const chip = this.page.getByTestId('wb-ws-chip');
    return {
      state: (await chip.getAttribute('data-state')) ?? '',
      title: (await chip.locator('.wb-ws-chip-title').innerText()).trim(),
    };
  }

  /** The status line under the worksheet's name ("Saved · v2.", "Unsaved changes since v1."). */
  async worksheetStatus(): Promise<string> {
    await this.openWorksheets();
    return (await this.page.getByTestId('wb-ws-status').innerText()).trim();
  }

  /** Save the tabs as a new worksheet in `project`, and wait for it to read as saved. */
  async saveWorksheetAs(title: string, project: string): Promise<void> {
    await this.openWorksheets();
    await this.page.getByTestId('wb-ws-save-as').click();
    const dialog = this.page.getByTestId('wb-ws-save-dialog');
    await dialog.getByTestId('wb-ws-name').fill(title);
    await dialog.getByTestId('wb-ws-project-select').selectOption({ label: project });
    await dialog.getByTestId('wb-ws-save-confirm').click();
    await expect(dialog).toHaveCount(0);
    await expect(this.page.getByTestId('wb-ws-chip')).toHaveAttribute('data-state', 'saved');
  }

  /**
   * Save over the bound worksheet with Ctrl+S from the editor, as a person would. Resolves once the
   * save has answered: saved again, or the conflict dialog a save made elsewhere since leaves.
   */
  async saveWorksheetWithKeyboard(): Promise<'saved' | 'conflict'> {
    await this.page.getByTestId('oql-editor').press('Control+s');
    const conflict = this.page.getByTestId('wb-ws-conflict');
    const saved = this.page.locator('[data-testid="wb-ws-chip"][data-state="saved"]');
    await expect(conflict.or(saved)).toBeVisible();
    return (await conflict.isVisible()) ? 'conflict' : 'saved';
  }

  /** Start a new, unsaved worksheet, discarding unsaved changes when asked. */
  async newWorksheet(): Promise<void> {
    await this.openWorksheets();
    await this.page.getByTestId('wb-ws-new').click();
    await this.discardIfAsked(this.page.locator('[data-testid="wb-ws-chip"][data-state="scratch"]'));
    await expect(this.page.getByTestId('wb-ws-chip')).toHaveAttribute('data-state', 'scratch');
  }

  /**
   * Show the saved worksheets of `project`. The pane follows the app's active project, which a
   * fresh browser context has not chosen yet.
   */
  async selectWorksheetProject(project: string): Promise<void> {
    await this.openWorksheets();
    await this.page.getByTestId('wb-ws-project').selectOption({ label: project });
  }

  /**
   * Make `project` the one the workbench queries: each project has a schema of its own, and the
   * workbench reads the working project's. Chosen under "Saved in", which sets the working project.
   * Matched by name whatever the person's standing — a project they only read is labelled
   * "<name> (viewer)" there.
   */
  async useProject(project: string): Promise<void> {
    await this.openWorksheets();
    const select = this.page.getByTestId('wb-ws-project');
    const named = (o: { text: string }) => o.text === project || o.text.startsWith(`${project} (`);
    const options = () => select.locator('option').evaluateAll((els) =>
      els.map((el) => ({ value: (el as HTMLOptionElement).value, text: el.textContent?.trim() ?? '' })));
    // The list is read once the panel shows; until the projects arrive it holds only the prompt.
    await expect.poll(async () => (await options()).map((o) => o.text), {
      message: `a project named ${project} under "Saved in"`,
    }).toContainEqual(expect.stringMatching(new RegExp(`^${project.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}( \\(|$)`)));
    const option = (await options()).find(named);
    await select.selectOption(option!.value);
    await expect(select).toHaveValue(option!.value);
  }

  /** The result's "save as data product" button, and the sentence that says why it is disabled. */
  saveAsProductButton(): Locator {
    return this.page.getByTestId('oql-save-product');
  }

  saveAsProductReason(): Locator {
    return this.page.getByTestId('oql-save-product-reason');
  }

  /**
   * The project's saved worksheets as the list shows them, newest save first — once the list has
   * settled: a refresh after a save keeps the previous items on screen, marked `aria-busy`, until
   * its answer arrives.
   */
  async savedWorksheetTitles(): Promise<string[]> {
    await this.openWorksheets();
    const list = this.page.getByTestId('wb-ws-list');
    await expect(list).toBeVisible();
    await expect(list).not.toHaveAttribute('aria-busy', 'true');
    return list.getByTestId('wb-ws-item').evaluateAll((els) => els.map((el) => el.getAttribute('data-title') ?? ''));
  }

  /** Open a saved worksheet from the list by its name, discarding unsaved changes when asked. */
  async openSavedWorksheet(title: string): Promise<void> {
    await this.openWorksheets();
    await this.page.locator(`[data-testid="wb-ws-item"][data-title="${title.replace(/"/g, '\\"')}"]`).click();
    const opened = this.page.getByTestId('wb-ws-chip').locator('.wb-ws-chip-title').getByText(title, { exact: true });
    await this.discardIfAsked(opened);
    await expect(this.page.getByTestId('wb-ws-chip').locator('.wb-ws-chip-title')).toHaveText(title);
  }

  /**
   * The unsaved-changes question appears only when there is something to lose; wait for it or for
   * the gesture's outcome, whichever comes, and answer "Discard and continue" when it is asked.
   */
  private async discardIfAsked(outcome: Locator): Promise<void> {
    const discard = this.page.getByTestId('wb-ws-discard-confirm');
    await expect(discard.or(outcome)).toBeVisible();
    if (await discard.isVisible()) await discard.click();
  }
}
