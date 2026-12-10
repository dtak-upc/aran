import { test, expect, specUser } from '../fixtures';
import { EXPECTED } from '../data';

test.use(specUser('q2'));

// Two passes at the workbench around a full journey (two uploads, a join, integrate, promote).
test.describe.configure({ timeout: 10 * 60 * 1000 });

/**
 * Q2 — a failure is one card, in the result's place, that says what kind of failure it is, where,
 * and in the engine's own words (audit §4.3 S2 and S5, J5-F15, J5-F16, rule R4; UI Tier B1b).
 *
 * The tenant starts with nothing promoted, so the first half is the no-schema state the state
 * matrix promises: the editor and Run stay, the result area shows the guide card, and Run answers
 * NO_SCHEMA as the error card. After a promote: a syntax error points at its line and column; an
 * unknown property offers the names that resolve, and accepting one is an edit, not a run; and a
 * failure after a success REPLACES the grid — `WorkbenchPage.run` must never find both.
 */

const ACM_TITLES: string[] = [...EXPECTED.acmTitles];

test('the error card: no schema, a syntax error, an unknown name — each in the result\'s place', async ({
  journey, alignments, workbench, page,
}) => {
  await test.step('Before any promote: the guide card, with the editor and Run kept', async () => {
    await workbench.goto();
    await expect(page.getByTestId('wb-no-schema')).toBeVisible();
    await expect(page.getByTestId('oql-run')).toBeEnabled();
    expect(await workbench.resultState()).toBe('idle');
  });

  await test.step('Run before any promote answers NO_SCHEMA as the card, linking to Versions', async () => {
    await workbench.run('SELECT Anything.x FROM Anything');
    const card = await workbench.errorCard();
    expect(card.kind).toBe('no-schema');
    expect(card.errorCode).toBe('NO_SCHEMA');
    await expect(page.getByTestId('oql-error').getByRole('link', { name: 'Promote a version' })).toHaveAttribute('href', '/versions');
    await expect(page.getByTestId('wb-no-schema')).toHaveCount(0);
    expect(await workbench.resultState()).toBe('error');
  });

  await test.step('Load papers and researchers, join them, integrate and promote', async () => {
    await journey.bootstrapSources({
      project: 'q2-proj',
      repo: 'q2-files',
      sources: [
        { name: 'acm', file: 'acm_papers.csv' },
        { name: 'researchers', file: 'researchers.csv' },
      ],
    });
    await alignments.goto();
    await alignments.selectProject('q2-proj');
    await alignments.selectSources('acm', 'researchers');
    await alignments.addAlignment({
      leftProp: 'author_ref', rightProp: 'rid',
      label: 'authorKey', kind: 'join', relationship: 'hasAuthor',
    });
    await alignments.integrate();
    await alignments.promote();
    await workbench.goto();
    expect(await workbench.waitForCatalogClasses()).toEqual(expect.arrayContaining(['Int_acm']));
  });

  await test.step('A success, then a syntax error: the error replaces the grid (R4), at its line and column', async () => {
    await workbench.run('SELECT Int_acm.title FROM Int_acm');
    expect([...(await workbench.column('title'))].sort()).toEqual([...ACM_TITLES].sort());

    // Two lines, the second cut short: the parser's position is reported as line 2. A template
    // literal with a real line break, so E2eOqlCorpusTest reads the statement the spec sends.
    await workbench.run(`SELECT Int_acm.title
FROM`);
    const card = await workbench.errorCard();
    expect(card.kind).toBe('syntax');
    expect(card.errorCode).toBe('INVALID_OQL');
    expect(card.location).toMatch(/^line 2, column \d+$/);
    await expect(page.getByTestId('oql-results')).toHaveCount(0);
    expect(await workbench.resultState()).toBe('error');
  });

  await test.step('An unknown property: the engine\'s words verbatim, and the names that resolve', async () => {
    await workbench.run('SELECT Int_acm.titel FROM Int_acm');
    const card = await workbench.errorCard();
    expect(card.kind).toBe('unknown-name');
    // The planner's own sentence, unchanged (W-B2 keeps it byte-identical; the docs quote it).
    expect(card.message).toContain("has no property 'titel'");
    expect(card.location).toBe('line 1, column 16');

    // Accepting the suggestion is one edit to the text — it does not run anything (R1).
    await workbench.acceptSuggestion('title');
    expect(await workbench.editorText()).toBe('SELECT Int_acm.title FROM Int_acm');
    await expect(page.getByTestId('oql-error')).toBeVisible();

    await page.getByTestId('oql-run').click();
    await expect(page.getByTestId('oql-results')).toBeVisible({ timeout: 120_000 });
    await expect(page.getByTestId('oql-error')).toHaveCount(0);
    expect([...(await workbench.column('title'))].sort()).toEqual([...ACM_TITLES].sort());
  });

  await test.step('A check-oql finding is advice under the editor, never the error card', async () => {
    await workbench.fill('SELECT Int_acm.titel FROM Int_acm');
    await expect(page.getByTestId('oql-diagnostic')).toBeVisible({ timeout: 30_000 });
    // The result on screen is still the last run's — a diagnostic never replaces it.
    await expect(page.getByTestId('oql-error')).toHaveCount(0);
    await expect(page.getByTestId('oql-results')).toBeVisible();
  });

  await test.step('History keeps the failures with the successes, each with how it ended', async () => {
    const entries = await workbench.historyEntries();
    expect(entries.find((e) => e.text === 'SELECT Int_acm.titel FROM Int_acm')?.status).toBe('error');
    expect(entries.find((e) => e.text === 'SELECT Int_acm.title FROM Int_acm')?.status).toBe('ok');
  });

  await test.step('A refused SQL habit says what OQL writes instead, and opens a SQL tab when only SQL has it', async () => {
    await workbench.run("SELECT Int_acm.title FROM Int_acm WHERE Int_acm.title LIKE '%a%'");
    const card = await workbench.errorCard();
    expect(card.kind).toBe('syntax');
    // The parser's own words first, unchanged; the hint on a line of its own.
    expect(card.message).toContain("got 'LIKE'");
    expect(card.hint).toBe('OQL has no LIKE: it compares with =, <>, <, <=, > and >=. To match a pattern, use SQL mode.');

    await page.getByTestId('oql-error').getByRole('button', { name: 'Open a SQL tab' }).click();
    await expect(page.getByTestId('wb-lang-sql')).toHaveAttribute('aria-pressed', 'true');
  });
});
