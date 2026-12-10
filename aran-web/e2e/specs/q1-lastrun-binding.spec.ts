import { readFile } from 'node:fs/promises';
import { test, expect, specUser } from '../fixtures';
import { EXPECTED } from '../data';

test.use(specUser('q1'));

// A full journey (two uploads, a join, integrate, promote) before the worksheet is driven.
test.describe.configure({ timeout: 10 * 60 * 1000 });

/**
 * Q1 — every action on a result is bound to the run that produced it (audit §4.2 R3, J5-F1; UI
 * Tier B1b). The analyst's real sequence: run a query, start typing the next question while the
 * answer is still on screen, then act on the answer — export it, save it as a product. Before the
 * worksheet each of those executed the EDITOR's text, so the file and the product held the
 * half-typed next question, not the rows on screen.
 *
 * What is asserted is what each action actually SENDS: the exported file's rows and the product
 * dialog's read-only definition are the run's, while the editor still holds the edit. The page
 * object reads the result pane's `data-state` rather than its copy, and the stale banner by id.
 */

const ACM_TITLES: string[] = [...EXPECTED.acmTitles];
/**
 * The researchers `researchers.csv` defines, derived from the corpus: every ACM row's author is one
 * of them and each of them authors an ACM paper (B1's "ten pairs over three distinct researchers"),
 * so the ACM slice's distinct authors are exactly the file's rows.
 */
const RESEARCHERS = [...new Set(EXPECTED.authorPairs.filter(([t]) => ACM_TITLES.includes(t)).map(([, r]) => r))];

test('export and save act on the run on screen, not on the edited editor (R3)', async ({
  journey, alignments, workbench, page,
}) => {
  await test.step('Load papers and researchers, join them, integrate and promote', async () => {
    await journey.bootstrapSources({
      project: 'q1-proj',
      repo: 'q1-files',
      sources: [
        { name: 'acm', file: 'acm_papers.csv' },
        { name: 'researchers', file: 'researchers.csv' },
      ],
    });
    await alignments.goto();
    await alignments.selectProject('q1-proj');
    await alignments.selectSources('acm', 'researchers');
    await alignments.addAlignment({
      leftProp: 'author_ref', rightProp: 'rid',
      label: 'authorKey', kind: 'join', relationship: 'hasAuthor',
    });
    await alignments.integrate();
    await alignments.promote();
  });

  const ran = 'SELECT Int_acm.title FROM Int_acm';
  const edited = 'SELECT Int_researchers.full_name FROM Int_researchers';

  await test.step('Run a query: the result is the run, and the pane says ok', async () => {
    await workbench.goto();
    const classes = await workbench.waitForCatalogClasses();
    expect(classes).toEqual(expect.arrayContaining(['Int_acm', 'Int_researchers']));
    await workbench.run(ran);
    expect([...(await workbench.column('title'))].sort()).toEqual([...ACM_TITLES].sort());
    expect(await workbench.resultState()).toBe('ok');
    await expect(workbench.staleBanner()).toHaveCount(0);
  });

  await test.step('Edit the editor without running: the result stays, and says it is stale', async () => {
    await workbench.fill(edited);
    await expect(workbench.staleBanner()).toBeVisible();
    expect(await workbench.resultState()).toBe('stale');
    // The grid is still the answer to the run, not emptied and not the edit's.
    expect([...(await workbench.column('title'))].sort()).toEqual([...ACM_TITLES].sort());
    expect(await workbench.editorText()).toBe(edited);
  });

  await test.step('Export every row: the file holds the run\'s rows, and says how many', async () => {
    const { download, notice } = await workbench.exportAllCsv();
    expect(notice).toBe(`Downloaded ${ACM_TITLES.length} rows as CSV.`);
    const csv = await readFile(await download.path(), 'utf8');
    for (const title of ACM_TITLES) expect(csv).toContain(title);
    for (const researcher of RESEARCHERS) expect(csv).not.toContain(researcher);
  });

  await test.step('Save as data product: the definition shown is the run\'s text', async () => {
    await page.getByTestId('oql-save-product').click();
    const definition = page.getByTestId('product-definition');
    await expect(definition).toHaveText(ran);
    await page.getByRole('button', { name: 'cancel' }).click();
    // Nothing the dialog did touched the editor (R2).
    expect(await workbench.editorText()).toBe(edited);
  });

  await test.step('"Run current" runs the edit; the result is the new run and no longer stale', async () => {
    await page.getByTestId('oql-stale-run').click();
    await expect(page.getByTestId('oql-results')).toBeVisible({ timeout: 120_000 });
    await expect(workbench.staleBanner()).toHaveCount(0);
    expect([...(await workbench.column('full_name'))].sort()).toEqual([...RESEARCHERS].sort());
    expect(await workbench.resultState()).toBe('ok');
  });
});
