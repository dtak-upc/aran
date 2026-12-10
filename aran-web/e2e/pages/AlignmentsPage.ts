import type { Locator, Page } from '@playwright/test';
import { chooseWorkingProject } from './ProjectSwitcher';
import { expect } from '@playwright/test';

/**
 * Alignments — enrolment, mapping CRUD, join discovery, review, integration, incremental
 * integration and promotion.
 *
 * The page is a STAGE LAYOUT (UI Tier C2): Enroll · Align · Review · Compile · Promote are tabs
 * (`align-stage-<stage>`), one stage panel on the page at a time (`align-stage-panel-<stage>`), the
 * stage in the address (`?stage=`). Every method below opens the stage it acts in first, so a spec
 * never has to know which stage is showing.
 *
 * DEVIATIONS FROM A NAIVE READING OF THE VIEW — load-bearing, so explained here:
 *
 * 1. Elements are picked in each side's LIST TWIN, not by clicking D3 graph nodes (UI Tier C2,
 *    audit J4-F3: the graph was the only picker and no node could take focus). Each side switches
 *    to its list (`align-<side>-view-list`) and clicks the option `align-<side>-node-<label>`. Two
 *    options can share a label (F18: a JSON source's top-level `title` and its nested
 *    `conference.title`); each carries its IRI as `data-iri`, and the SHALLOWEST IRI is the one
 *    declared directly on the class — the nested one always carries an extra `.<parentKey>`
 *    segment (`BootstrapEngine.sourcePropertyIri`, `JsonBootstrap.processObject`). This replaces
 *    reading the IRI off D3's `__data__`, which the list makes unnecessary.
 * 2. Choosing a dataset only BROWSES it (audit J4-F15): enrolment is explicit. `selectSources`
 *    enrols both datasets with each side's `align-<side>-enrol` and waits for
 *    `align-<side>-enrolled`, so every spec that aligns a pair still compiles both — the contract
 *    the old auto-enrol gave it, now said by the page instead of done behind it.
 * 3. A promote is confirmed in a dialog (`promote-confirm`, audit J4-F1): it shows the
 *    diff against the project's ACTIVE schema and says "this project", and its confirm button stays
 *    disabled until that diff and what the promote takes with it have loaded. A confirmed
 *    promote stays on this view: `align-version-badge` says "v<N> is live now." with links to
 *    the workbench and to Schema versions. `promote()` below waits for that badge, or for the
 *    promoted version's ACTIVE status badge should a caller be on the versions page.
 *
 * Join discovery runs only when asked — "Auto-Infer Join Alignments" or the modal's own
 * Run (UI-OD7, 2026-09-25, reversing design fact D3 / R3 of ui-resolutions.md). Nothing
 * pops a modal over the controls any more, so no method here dismisses one before it
 * acts; `closeDiscovery()` closes the panel `runDiscovery()` opened. A run's candidates are
 * also kept in the Review stage (J4-F26); accepting one in the panel accepts that kept row.
 */
export class AlignmentsPage {
  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto('/alignments');
    await expect(this.page.getByTestId('project-switcher')).toBeVisible({ timeout: 30_000 });
  }

  /** Open one stage of the layout (its tab), and wait for its panel. */
  async openStage(stage: 'sources' | 'align' | 'review' | 'compile'): Promise<void> {
    const tab = this.page.getByTestId(`align-stage-${stage}`);
    if ((await tab.getAttribute('aria-selected')) !== 'true') {
      await tab.click();
    }
    await expect(this.page.getByTestId(`align-stage-panel-${stage}`)).toBeVisible();
  }

  /** The Compile stage's "Rebuild draft schema (<n> sources)" button. */
  integrateButton(): Locator {
    return this.page.getByTestId('align-integrate');
  }

  /** The one sentence that says why the page's changing controls are disabled for this person. */
  readOnlyNote(): Locator {
    return this.page.locator('#align-read-only');
  }

  async selectProject(name: string): Promise<void> {
    await chooseWorkingProject(this.page, name);
    await this.openStage('align');
    // Changing the project kicks off an async repo+dataset listing fetch; the
    // left/right dataset selects hold only the placeholder option until it resolves.
    await expect(async () => {
      const count = await this.page.getByTestId('align-left-select').locator('option').count();
      expect(count).toBeGreaterThan(1);
    }).toPass({ timeout: 30_000 });
  }

  /**
   * The dataset selects render each option as `"{name} ({repoName})"`, so a bare
   * `selectOption({ label: name })` never matches — resolve the real value by the
   * name prefix instead. Retries: the option list is populated by the same async
   * fetch `selectProject` waits on, and this can be called right after it.
   */
  private async selectDatasetOption(testId: string, datasetName: string): Promise<void> {
    const select = this.page.getByTestId(testId);
    await expect(async () => {
      const value = await select.locator('option').evaluateAll((opts, name) => {
        const match = opts.find((o) => (o.textContent ?? '').trim().startsWith(`${name} (`));
        return match ? (match as HTMLOptionElement).value : null;
      }, datasetName);
      if (!value) {
        throw new Error(`no "${datasetName} (…)" option yet in ${testId}`);
      }
      await select.selectOption(value);
    }).toPass({ timeout: 30_000 });
  }

  async selectSources(left: string, right: string): Promise<void> {
    await this.openStage('align');
    // Reset both sides to the placeholder FIRST. Each select disables whatever
    // dataset is currently chosen on the OTHER side (by design — R5 in
    // ui-resolutions.md — a source cannot be aligned with itself). That is a
    // real deadlock hazard across consecutive calls, not just a theoretical
    // one: A5's join loop calls selectSources('dblp','researchers') then
    // immediately selectSources('researchers','affiliations') — the second
    // call's new LEFT target ('researchers') is exactly the first call's RIGHT
    // value, still live on the page. A naive "set left, then right" order
    // retries selecting the now-disabled 'researchers' option on the left for
    // the full 30s and times out, never reaching the right side at all — this
    // looked exactly like the imported `affiliations` dataset being silently
    // absent from the picker (F20) until
    // the DOM snapshot at failure showed `affiliations` present and enabled
    // the whole time, with the LEFT select still stuck on the PREVIOUS call's
    // dataset. Clearing both to the always-enabled placeholder option first
    // removes any such collision before either side is set to its real target
    // — the fix belongs here, not in the product.
    await this.page.getByTestId('align-left-select').selectOption('');
    await this.page.getByTestId('align-right-select').selectOption('');
    await this.selectDatasetOption('align-left-select', left);
    await this.selectDatasetOption('align-right-select', right);
    // Choosing a dataset only browses it (J4-F15); enrol both, explicitly, as a person would.
    await this.enrolSide('left', left);
    await this.enrolSide('right', right);
  }

  /** Enrol the dataset shown on one side, unless it already is; fails with the page's reason. */
  private async enrolSide(side: 'left' | 'right', datasetName: string): Promise<void> {
    const enrolled = this.page.getByTestId(`align-${side}-enrolled`);
    const enrol = this.page.getByTestId(`align-${side}-enrol`);
    await expect(enrolled.or(enrol)).toBeVisible({ timeout: 30_000 });
    if (await enrolled.isVisible()) {
      return;
    }
    await enrol.click();
    const refused = this.page.getByTestId(`align-${side}-enrol-error`);
    await expect(enrolled.or(refused)).toBeVisible({ timeout: 60_000 });
    if (await refused.isVisible()) {
      throw new Error(`enrolling ${datasetName} was refused: ${(await refused.textContent()) ?? ''}`);
    }
  }

  /**
   * Picks the element labelled `label` in one side's list twin (see the class doc, deviation 1),
   * retrying while the schema loads. Among same-labelled options it picks the SHALLOWEST IRI —
   * the property declared directly on the class, not a nested key of the same name (F18).
   */
  private async pickElement(side: 'left' | 'right', label: string): Promise<void> {
    const listView = this.page.getByTestId(`align-${side}-view-list`);
    // The view toggle appears once the side's schema has loaded.
    await expect(listView).toBeVisible({ timeout: 200_000 });
    if ((await listView.getAttribute('aria-pressed')) !== 'true') {
      await listView.click();
    }
    const candidates = this.page.getByTestId(`align-${side}-list`).getByTestId(`align-${side}-node-${label}`);
    await expect(async () => {
      const withIris = await candidates.evaluateAll((els) =>
        els.map((el, i) => ({ i, iri: el.getAttribute('data-iri') ?? '' })),
      );
      if (withIris.length === 0) {
        throw new Error(`no element labelled "${label}" in the ${side} list yet`);
      }
      const shallowest = withIris.reduce((a, b) => (b.iri.length < a.iri.length ? b : a));
      const option = candidates.nth(shallowest.i);
      await option.click({ timeout: 5_000 });
      await expect(option).toHaveAttribute('aria-selected', 'true', { timeout: 2_000 });
    }).toPass({ timeout: 60_000 });
  }

  async addAlignment(opts: {
    leftProp: string;
    rightProp: string;
    label: string;
    kind: 'class' | 'datatype' | 'object' | 'join';
    relationship?: string;
  }): Promise<void> {
    await this.openStage('align');
    await this.pickElement('left', opts.leftProp);
    await this.pickElement('right', opts.rightProp);
    await this.page.getByTestId('align-kind-select').selectOption(opts.kind);
    await this.page.getByTestId('align-label-input').fill(opts.label);
    if (opts.kind === 'join') {
      // Join labels are packed "label|relationship|direction" by the operator.
      await this.page
        .getByTestId('align-relationship-input')
        .fill(opts.relationship ?? opts.label);
    }
    const mappingRows = this.page.locator('[data-testid^="align-mapping-"]');
    const before = await mappingRows.count();
    await this.page.getByTestId('align-add').click();
    // A row-count increase (not a bare visibility check) — handleAddAlignment
    // silently no-ops on a duplicate or malformed alignment, and a text-content
    // assertion against a row that was already there for a different reason
    // would pass for the wrong reason.
    await expect(mappingRows).toHaveCount(before + 1, { timeout: 15_000 });
  }

  /**
   * Runs join discovery and waits for its candidates. Discovery runs only when asked
   * (UI-OD7): "Auto-Infer Join Alignments" opens the panel (and starts a run when the
   * pair has no candidates yet), and the panel's own Run re-runs it — so this clicks Run
   * only when the open did not already start one.
   */
  async runDiscovery(): Promise<void> {
    const outcome = await this.discover();
    expect(
      outcome.state,
      `join discovery settled as '${outcome.state}' (${outcome.pairsScored ?? '?'} pairs compared), not with candidates: ${outcome.message}`,
    ).toBe('candidates');
  }

  /**
   * Runs join discovery and returns how it settled — the modal's
   * `align-discovery-outcome` (`data-state`: candidates | partial | degraded |
   * no-profile | unmeasured | none | error). Since A10 (J3-F5) a run that could not score says so
   * instead of looking like two sources that share nothing, so a spec asserting an
   * ABSENCE (c3) can tell a correct rejection from a broken run.
   *
   * Per R3, discovery may already be running (or have already popped its modal)
   * before this is called — this does not assume it starts closed, and waits for an
   * outcome NEWER than the one on screen (`data-run`) rather than trusting that its
   * own click is what triggered the run.
   */
  async discover(): Promise<{ state: string; pairsScored: number | null; message: string }> {
    const panel = this.page.getByTestId('align-discovery-panel');
    if (!(await panel.isVisible())) {
      await this.openStage('align');
    }

    // The modal's own run control lives INSIDE the modal, so it cannot open one that is
    // closed (F10): open from the outside first whenever it is not already showing.
    if (!(await panel.isVisible())) {
      await expect(async () => {
        if (!(await panel.isVisible())) {
          await this.page.getByTestId('align-discovery-open').click({ timeout: 5_000 });
        }
      }).toPass({ timeout: 60_000 });
    }
    await expect(panel).toBeVisible();

    const outcome = this.page.getByTestId('align-discovery-outcome');
    // evaluateAll, not getAttribute: it does not wait for an element that a run in
    // flight has just unmounted.
    const settledRun = async (): Promise<number> =>
      outcome.evaluateAll((els) => {
        const raw = els[0]?.getAttribute('data-run');
        return raw ? Number(raw) : -1;
      });
    // Opening the panel on a pair with no candidates starts a run in the same click (UI-OD7:
    // discovery runs only from an explicit action, never from pair selection), and Run stays
    // disabled until it finishes. Run is clicked only when nothing is in flight; either way what
    // is awaited below is a run that settled after this call read its baseline.
    const runButton = this.page.getByTestId('align-discovery-run');
    const before = await settledRun();
    if (await runButton.isEnabled()) {
      await runButton.click();
    }
    // freyja scores every column pair of both sides; give it room.
    await expect
      .poll(settledRun, { timeout: 180_000, message: 'join discovery never settled' })
      .toBeGreaterThan(before);

    const state = (await outcome.getAttribute('data-state')) ?? '';
    const pairs = await outcome.getAttribute('data-pairs-scored');
    return {
      state,
      pairsScored: pairs ? Number(pairs) : null,
      message: (await outcome.innerText()).trim(),
    };
  }

  /** Closes the discovery panel without accepting anything — how the walkthrough's Step 6 ends. */
  async closeDiscovery(): Promise<void> {
    const closeButton = this.page.getByTestId('align-discovery-close');
    if (await closeButton.isVisible()) {
      await closeButton.click();
      await expect(this.page.getByTestId('align-discovery-panel')).toBeHidden();
    }
  }

  /** Candidate pairs in the order the UI ranked them. */
  async suggestions(): Promise<Array<{ left: string; right: string }>> {
    const rows = this.page.locator('[data-testid^="align-candidate-"]:not([data-testid*="check"])');
    return rows.evaluateAll((els) =>
      els
        .map((el) => ({
          left: el.getAttribute('data-left') ?? '',
          right: el.getAttribute('data-right') ?? '',
          rank: Number(el.getAttribute('data-rank') ?? 0),
        }))
        .sort((a, b) => a.rank - b.rank)
        .map(({ left, right }) => ({ left, right })),
    );
  }

  async acceptSuggestions(pairs: Array<[string, string]>): Promise<void> {
    const mappingsBefore = await this.page.locator('[data-testid^="align-mapping-"]').count();

    for (const [left, right] of pairs) {
      await this.page.getByTestId(`align-candidate-check-${left}-${right}`).check();
    }
    await this.page.getByTestId('align-candidates-accept').click();
    // The panel closes only when every candidate sent was added (J3-F4); a refused one keeps
    // it open with the server's reason on its row, which the assertion message carries.
    await expect(
      this.page.getByTestId('align-discovery-panel'),
      'a selected candidate was not added — see its row status in the discovery panel',
    ).toBeHidden({ timeout: 30_000 });

    // The mapping count going up is the evidence a suggestion was actually persisted, and
    // C1/C2 rest entirely on that having happened.
    await expect(this.page.locator('[data-testid^="align-mapping-"]')).toHaveCount(
      mappingsBefore + pairs.length,
      { timeout: 30_000 },
    );
  }

  /** Full rebuild of every enrolled source into a DRAFT. */
  async integrate(): Promise<void> {
    await this.openStage('compile');
    await this.page.getByTestId('align-integrate').click();
    await expect(this.page.getByTestId('align-promote')).toBeEnabled({ timeout: 180_000 });
  }

  /** The sources the incremental picker offers — already-integrated ones must not appear. */
  async incrementalOptions(): Promise<string[]> {
    await this.openStage('compile');
    const select = this.page.getByTestId('align-incremental-select');
    return select.locator('option').allInnerTexts();
  }

  async incrementalAdd(datasetName: string): Promise<void> {
    await this.openStage('compile');
    await this.page
      .getByTestId('align-incremental-select')
      .selectOption({ label: datasetName });
    await this.page.getByTestId('align-incremental-add').click();
    await expect(this.page.getByTestId('align-promote')).toBeEnabled({ timeout: 180_000 });
  }

  /**
   * Model-aware promotion, confirmed. The view calls the model-aware endpoint (via
   * `actions.promoteRun`; see AlignmentsView.confirmPromote), so the run becomes the
   * model's baseline.
   *
   * `align-promote` opens the confirmation (J4-F1); its confirm button waits for the diff
   * against ACTIVE, which the click below waits for too. A refusal — the draft was
   * superseded, say — stays in the dialog as `promote-confirm-error`, and this fails at once with its text.
   *
   * A successful promote stays on this view and shows `align-version-badge` ("v<N> is live
   * now."), which ends the wait; the ACTIVE status badge on the versions page is kept as a
   * second signal.
   */
  async promote(): Promise<void> {
    // Count the ACTIVE badges BEFORE promoting. Waiting for "an ACTIVE badge
    // exists" is not a completion signal at all on the second promotion in a
    // spec: the badge left by the FIRST promotion already satisfies it, so the
    // wait returns instantly and the spec goes on to assert against a schema
    // that was never promoted. B5 does exactly two cycles. What actually marks
    // this promotion is the count going UP.
    const activeBadges = this.page.locator('[data-testid="version-status-badge"]', {
      hasText: 'ACTIVE',
    });
    const before = await activeBadges.count();

    await this.openStage('compile');
    await this.page.getByTestId('align-promote').click();
    const dialog = this.page.getByTestId('promote-confirm');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('this project');
    await this.page.getByTestId('promote-confirm-confirm').click({ timeout: 60_000 });

    // A refusal ends the wait at once — thrown inside toPass it would only be retried.
    const refusal = this.page.getByTestId('promote-confirm-error');
    let refused: string | null = null;
    await expect(async () => {
      if (await refusal.isVisible()) {
        refused = (await refusal.textContent()) ?? 'no reason given';
        return;
      }
      // The view stays put after a promote and says the version is live.
      if (await this.page.getByTestId('align-version-badge').isVisible()) {
        return;
      }
      expect(await activeBadges.count()).toBeGreaterThan(before);
    }).toPass({ timeout: 120_000 });
    if (refused !== null) {
      throw new Error(`promote refused: ${refused}`);
    }
  }
}
