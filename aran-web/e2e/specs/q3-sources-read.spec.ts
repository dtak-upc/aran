import { test, expect, specUser } from '../fixtures';
import { EXPECTED } from '../data';

test.use(specUser('q3'));

// An upload, a Postgres import, a refresh, a join, integrate and promote before the query.
test.describe.configure({ timeout: 10 * 60 * 1000 });

/**
 * Q3 — "Sources read" over a dual-access dataset (audit §4.3 S6, J5-F12, §6.3's per-scan
 * annotations; UI Tier B1b). The one shape placement chooses between today: a table imported
 * from a relational repository with Federated Execution on, whose lake copy has an `Every`
 * refresh policy and a successful refresh — so the planner may read it live or from the copy, per
 * query, and says why.
 *
 * Uses A4's source: the compose `source-postgres` and its `affiliations` table, here on a
 * repository with Federated Execution ticked. What is asserted is what the page can promise
 * whichever way the cost model decides: the dataset is listed by NAME (from the plan's own `scans`,
 * W-B7, never parsed out of a view name), its access is Live or Snapshot with the engine's word
 * on `data-access`, the placement reason is shown as the server worded it, and the plan tree's
 * scan carries the same access. Which of the two is chosen is the cost model's business
 * (λ uncalibrated, register V56/V57), and is deliberately not pinned.
 */

const COUNTRY_BY_INSTITUTION: Record<string, string> = {
  // docker/e2e/source-db/init.sql — the seeded `affiliations` rows, keyed by institution.
  'Universitat Politecnica de Catalunya': 'Spain',
  'Massachusetts Institute of Technology': 'USA',
};

/**
 * researchers.csv's people: every ACM paper's author is one of them and each authors one (B1's
 * "three distinct researchers"), so the ACM slice's distinct authors are exactly the file's rows.
 */
const ACM_TITLES: string[] = [...EXPECTED.acmTitles];
const CSV_RESEARCHERS = new Set(EXPECTED.authorPairs.filter(([t]) => ACM_TITLES.includes(t)).map(([, r]) => r));

/** researchers.csv × affiliations: (full_name, country), composed from the corpus and init.sql. */
const RESEARCHER_COUNTRY = EXPECTED.affiliationPairs
  .filter(([name]) => CSV_RESEARCHERS.has(name))
  .map(([name, institution]) => `${name} | ${COUNTRY_BY_INSTITUTION[institution]}`);

test('Sources read names a dual-access dataset, how it was read and why', async ({
  journey, repositories, datasets, alignments, workbench, page,
}) => {
  await test.step('Upload researchers.csv into a project', async () => {
    await journey.bootstrapSources({
      project: 'q3-proj',
      repo: 'q3-files',
      sources: [{ name: 'researchers', file: 'researchers.csv' }],
    });
  });

  await test.step('Connect the Postgres source with Federated Execution, and import affiliations', async () => {
    await repositories.goto();
    await repositories.createPostgres('q3-proj', 'q3-pg', { federated: true });
    await datasets.goto();
    await datasets.importTable('q3-proj', 'q3-pg', 'affiliations');
    await datasets.waitForBootstrap('affiliations');
  });

  await test.step('Put the copy on an hourly policy and refresh it, so placement may serve it', async () => {
    // A never-refreshed Every copy is illegal to serve; one refreshed within the grace window is a
    // real choice the cost model makes per query.
    await datasets.setRefreshPolicy('affiliations', 3_600);
    await datasets.refreshNow('affiliations');
    await expect(datasets.freshness().getByTestId('dataset-freshness-age'))
      .not.toHaveText('never refreshed', { timeout: 120_000 });
    await datasets.enrolInModel('affiliations');
  });

  await test.step('Join researchers to their affiliation, integrate and promote', async () => {
    await alignments.goto();
    await alignments.selectProject('q3-proj');
    await alignments.selectSources('researchers', 'affiliations');
    await alignments.addAlignment({
      leftProp: 'affiliation_ref', rightProp: 'aff_id',
      label: 'affiliationKey', kind: 'join', relationship: 'hasAffiliation',
    });
    await alignments.integrate();
    await alignments.promote();
  });

  await test.step('Query each researcher\'s country across the two sources', async () => {
    await workbench.goto();
    const classes = await workbench.waitForCatalogClasses();
    expect(classes).toEqual(expect.arrayContaining(['Int_researchers', 'Int_affiliations']));
    await workbench.run(
      'SELECT Int_researchers.full_name, Int_affiliations.country ' +
      'FROM Int_researchers -[hasAffiliation]-> Int_affiliations',
    );
    const rows = await workbench.rows();
    expect(rows.map((r) => r.join(' | ')).sort()).toEqual([...RESEARCHER_COUNTRY].sort());
  });

  await test.step('Sources read: affiliations by name, Live or Snapshot, with the placement reason', async () => {
    const read = await workbench.sourcesRead();
    const affiliations = read.find((r) => r.dataset === 'affiliations');
    expect(affiliations, `no affiliations row in Sources read: ${JSON.stringify(read)}`).toBeDefined();
    expect(['FEDERATED', 'MATERIALIZED']).toContain(affiliations!.access);
    expect(affiliations!.chip).toBe(affiliations!.access === 'FEDERATED' ? 'Live' : 'Snapshot');
    // The decision's own sentence — present because the copy made it a real choice.
    expect(affiliations!.reason, 'a dual-access dataset with a fresh Every copy has a placement reason').toBeTruthy();

    // The uploaded file has one way to be read: the lake copy, with no decision to report.
    const researchers = read.find((r) => r.dataset === 'researchers');
    expect(researchers, `no researchers row in Sources read: ${JSON.stringify(read)}`).toBeDefined();
    expect(researchers!.access).toBe('MATERIALIZED');
    expect(researchers!.reason).toBeNull();

    // The plan tree's scan of affiliations carries the same access (data-access keeps the wire value).
    await workbench.openResultTab('plan');
    const accesses = await page.locator('[data-testid="plan-node"][data-kind="SCAN"]')
      .evaluateAll((els) => els.map((el) => el.getAttribute('data-access')));
    expect(accesses).toContain(affiliations!.access);
  });
});
