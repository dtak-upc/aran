import { test, expect, specUser } from '../fixtures';
import { EXPECTED } from '../data';

test.use(specUser('q4'));

// A full journey (two uploads, a join, integrate, promote) before the worksheet is driven.
test.describe.configure({ timeout: 10 * 60 * 1000 });

/**
 * Q4 — the SQL tier is a buffer of its own (audit §4.3 S1/S3, J5-F5, J5-F6; UI Tier B1b). Before
 * the worksheet, switching to SQL kept the OQL text in the editor and ran it as SQL; a catalog
 * gesture wrote OQL into a SQL statement. Now each tab holds one text per tier: switching never
 * converts or loses either, the schema panel lists the source tables a SQL statement types, the
 * SQL tier's Explain shows the view definitions those statements read, and the OQL-only actions
 * (export every row, save as data product) are not offered on a SQL result.
 */

const ACM_TITLES: string[] = [...EXPECTED.acmTitles];

test('the SQL tier keeps its own text, lists its tables, explains its views', async ({
  journey, alignments, workbench, page,
}) => {
  await test.step('Load papers and researchers, join them, integrate and promote', async () => {
    await journey.bootstrapSources({
      project: 'q4-proj',
      repo: 'q4-files',
      sources: [
        { name: 'acm', file: 'acm_papers.csv' },
        { name: 'researchers', file: 'researchers.csv' },
      ],
    });
    await alignments.goto();
    await alignments.selectProject('q4-proj');
    await alignments.selectSources('acm', 'researchers');
    await alignments.addAlignment({
      leftProp: 'author_ref', rightProp: 'rid',
      label: 'authorKey', kind: 'join', relationship: 'hasAuthor',
    });
    await alignments.integrate();
    await alignments.promote();
  });

  const oql = 'SELECT Int_acm.title FROM Int_acm';

  await test.step('Write OQL, then switch to SQL: the SQL buffer is its own, and empty', async () => {
    await workbench.goto();
    await workbench.waitForCatalogClasses();
    await workbench.fill(oql);
    // No source table in the OQL tier — it names integrated classes, not tables.
    expect(await workbench.sourceTableNames()).toEqual([]);
    await workbench.setLang('sql');
    await expect(page.getByRole('textbox', { name: 'SQL query' })).toBeVisible();
    expect(await workbench.editorText()).toBe('');
  });

  const table = await test.step('The schema panel lists the source tables a SQL statement types', async () => {
    let names: string[] = [];
    await expect(async () => {
      names = await workbench.sourceTableNames();
      expect(names.length).toBeGreaterThan(0);
    }).toPass({ timeout: 30_000 });
    // Discovered, then pinned to the acm source — the name SourceCatalog derives for it.
    const acm = names.find((n) => /acm/i.test(n));
    expect(acm, `no acm-ish source table: ${names.join(', ')}`).toBeDefined();
    return acm!;
  });

  await test.step('Run SQL over the source table: the rows, and no OQL-only actions on them', async () => {
    await workbench.run(`SELECT title FROM ${table} ORDER BY title`);
    expect(await workbench.column('title')).toEqual([...ACM_TITLES].sort());
    // Export-every-row and save-as-product execute OQL (`/api/query/export`, `materialize-oql`):
    // a SQL result never offers them, rather than offering a button that fails.
    await expect(page.getByTestId('oql-save-product')).toHaveCount(0);
    await page.getByTestId('oql-export').click();
    await expect(page.getByTestId('oql-export-page')).toBeVisible();
    await expect(page.getByTestId('oql-export-all')).toHaveCount(0);
    await page.keyboard.press('Escape');
  });

  await test.step('Back to OQL: its text is exactly as written; back to SQL: so is that one', async () => {
    await workbench.setLang('oql');
    expect(await workbench.editorText()).toBe(oql);
    await workbench.setLang('sql');
    expect(await workbench.editorText()).toBe(`SELECT title FROM ${table} ORDER BY title`);
  });

  await test.step('Explain in the SQL tier shows the view definitions its statements read', async () => {
    const ddl = await workbench.explain();
    expect(ddl).toContain('CREATE');
    expect(ddl).toMatch(/int_/);
  });

  await test.step('History says which tier each query ran in', async () => {
    const entries = await workbench.historyEntries();
    expect(entries.find((e) => e.text === `SELECT title FROM ${table} ORDER BY title`)?.lang).toBe('sql');
  });
});
