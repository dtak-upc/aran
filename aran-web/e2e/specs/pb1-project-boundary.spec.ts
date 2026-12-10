import { readFileSync } from 'node:fs';
import type { BrowserContext, Page } from '@playwright/test';
import { test, expect, specUser, secondPerson, aranPages, type AranPages } from '../fixtures';
import { fixturePath } from '../data';
import { secondPersonIdFor } from '../stack/specUsers';

test.use(specUser('pb1'));

/**
 * PB1 — a project is a read boundary inside one organisation, told as one story by two people.
 *
 * The spec's own user is an organisation owner and creates project A; the second person is an
 * organisation MEMBER (an owner reads every project, so only a member can be shown the boundary):
 *
 *  1. A holds a promoted schema and a product. The second person, not a member of A, does not see
 *     it listed, and A's addresses — a dataset, a product, a class, the versions — show the
 *     not-found or no-project state, never A's data; no answer about A's things succeeds.
 *  2. Made a viewer, they see A, query it and open its product, find the changing controls
 *     disabled with the reason shown, and a change sent anyway is refused (403).
 *  3. Made an editor, the same control is enabled and a change succeeds.
 *  4. They create B, holding a class of the same name over different rows. Each project's
 *     workbench answers with its own rows, and B's promote changes neither A's versions nor A's
 *     answer.
 *
 * Serial: each test is the next chapter and reads what the one before it made.
 */
test.describe.configure({ mode: 'serial', timeout: 12 * 60 * 1000 });

const A = 'pb1-a';
const B = 'pb1-b';
const CLASS = 'Int_acm';
const QUERY = `SELECT ${CLASS}.paper_id FROM ${CLASS}`;
const MEMBER_ID = secondPersonIdFor('pb1');
const VIEWER_REASON = 'You are a viewer of this project. Ask one of its admins for the editor role.';

/** A fixture's first column, which is each paper's id: A's rows are P-…, B's are C-…. */
function paperIds(file: string): string[] {
  return readFileSync(fixturePath(file), 'utf8').trim().split('\n').slice(1).map((line) => line.split(',')[0]).sort();
}
const A_IDS = paperIds('acm_papers.csv');
const B_IDS = paperIds('curated_papers.csv');

/** What the first chapter made, read off the pages that show it. */
const made = { projectId: '', datasetId: '', productId: '' };

type Pages = AranPages;

/** Load papers and researchers into a new project, join them, rebuild and promote its schema. */
async function buildSchema(p: Pages, project: string, papersFile: string): Promise<void> {
  await p.projects.goto();
  await p.projects.create(project, `e2e ${project}`);
  await p.repositories.goto();
  await p.repositories.createFileSystem(project, `${project}-files`);
  await p.datasets.registerFile(project, `${project}-files`, 'acm', papersFile);
  await p.datasets.registerFile(project, `${project}-files`, 'researchers', 'researchers.csv');
  await p.alignments.goto();
  await p.alignments.selectProject(project);
  // Selecting the two sides enrols them, as a person would on the Align stage.
  await p.alignments.selectSources('acm', 'researchers');
  await p.alignments.addAlignment({
    leftProp: 'author_ref', rightProp: 'rid', label: 'authorKey', kind: 'join', relationship: 'hasAuthor',
  });
  await p.alignments.integrate();
  await p.alignments.promote();
}

/** The paper ids the workbench answers for `project`, sorted. */
async function answerOf(p: Pages, project: string): Promise<string[]> {
  await p.workbench.goto();
  await p.workbench.useProject(project);
  expect(await p.workbench.waitForCatalogClasses()).toContain(CLASS);
  await p.workbench.run(QUERY);
  return [...(await p.workbench.column('paper_id'))].sort();
}

/**
 * Every answer the second person's page gets about A's project, dataset or product that is not a
 * refusal. The boundary says there must be none — not just that the page shows nothing.
 */
function watchForA(page: Page): string[] {
  const leaks: string[] = [];
  page.on('response', (response) => {
    const url = response.url();
    if (!url.includes('/api/')) return;
    const ids = [made.projectId, made.datasetId, made.productId].filter(Boolean);
    if (ids.some((id) => url.includes(id)) && response.status() < 300) leaks.push(`${response.status()} ${url}`);
  });
  return leaks;
}

let member: { context: BrowserContext; page: Page; pages: Pages } | null = null;

test.beforeAll(async ({ browser }, testInfo) => {
  member = await secondPerson(browser, 'pb1', testInfo.project.use.baseURL);
});

test.afterAll(async () => {
  await member?.context.close();
});

test('1. a project the second person is not a member of is neither listed nor readable by its address', async ({ page }) => {
  const admin = aranPages(page);
  const { projects, datasets, products } = admin;
  const them = member!.pages;

  await test.step('The admin builds and promotes A\'s schema, and saves a product over it', async () => {
    await buildSchema(admin, A, 'acm_papers.csv');
    expect(await answerOf(admin, A)).toEqual(A_IDS);
    await products.saveCurrentQueryAsProduct({ project: A, name: 'pb1_papers', accessMode: 'VIRTUAL' });
    made.productId = await products.open(A, 'pb1_papers');
    await datasets.goto();
    await datasets.open('acm');
    made.datasetId = datasets.openedId();
    made.projectId = await projects.open(A);
    expect(page.url()).toContain(made.projectId);
  });

  const leaks = watchForA(member!.page);

  await test.step('The second person does not see A among the projects', async () => {
    expect(await them.projects.names()).not.toContain(A);
  });

  await test.step('A\'s dataset and product, by address: not found', async () => {
    await member!.page.goto(`/datasets/${made.datasetId}`);
    await expect(them.datasets.notFound()).toBeVisible({ timeout: 30_000 });
    await them.products.gotoProduct(made.productId);
    await expect(them.products.pageState()).toContainText('Data product not found', { timeout: 30_000 });
    await expect(them.products.detailName()).toHaveCount(0);
  });

  await test.step('A\'s class and versions, with A forced as the working project: no project to read', async () => {
    // The working project is kept in the browser; a forged one names A. The list of projects the
    // server answers does not hold A, so the page drops it rather than read A's schema.
    const forge = () => member!.page.evaluate((id) => localStorage.setItem('aran.ui.activeProjectId', id), made.projectId);
    await forge();
    await them.classes.gotoClass(CLASS);
    await expect(them.classes.state()).toContainText('no project yet', { timeout: 30_000 });
    await forge();
    await them.versions.goto();
    await expect(them.versions.noProject()).toBeVisible({ timeout: 30_000 });
  });

  expect(leaks, 'an answer about A reached someone who may not read it').toEqual([]);
});

test('2. a viewer reads A and its product; every change is disabled with the reason, and refused', async ({
  projects,
}) => {
  const them = member!.pages;
  await projects.addMember(A, MEMBER_ID, 'Viewer');

  await test.step('The viewer sees A, as a viewer', async () => {
    expect(await them.projects.names()).toContain(A);
    await expect(them.projects.role(A)).toHaveText('Viewer');
  });

  await test.step('A query over A returns A\'s rows; saving it as a product is disabled, and says why', async () => {
    expect(await answerOf(them, A)).toEqual(A_IDS);
    await expect(them.workbench.saveAsProductButton()).toBeDisabled();
    await expect(them.workbench.saveAsProductReason()).toHaveText(VIEWER_REASON);
  });

  await test.step('A\'s product opens; deleting it is disabled, and says why', async () => {
    await them.products.gotoProduct(made.productId);
    await expect(them.products.detailName()).toHaveText('pb1_papers', { timeout: 60_000 });
    await expect(them.products.deleteButton()).toBeDisabled();
    await expect(member!.page.locator('#product-read-only')).toHaveText(VIEWER_REASON);
  });

  await test.step('Rebuilding A\'s schema is disabled, and says why', async () => {
    await them.alignments.goto();
    await them.alignments.openStage('compile');
    await expect(them.alignments.integrateButton()).toContainText('(2 sources)', { timeout: 30_000 });
    await expect(them.alignments.integrateButton()).toBeDisabled();
    await expect(them.alignments.integrateButton()).toHaveAttribute('aria-describedby', 'align-read-only');
    await expect(them.alignments.readOnlyNote()).toHaveText(VIEWER_REASON);
  });

  await test.step('A change sent anyway is refused: 403 PROJECT_ROLE_REQUIRED', async () => {
    const response = await them.api.post(`/api/projects/${made.projectId}/products`, {
      name: 'pb1_refused', oql: QUERY, accessMode: 'VIRTUAL',
    });
    expect(response.status()).toBe(403);
    expect((await response.json()).errorCode).toBe('PROJECT_ROLE_REQUIRED');
  });
});

test('3. made an editor, the same control is enabled and the change succeeds', async ({ projects }) => {
  const them = member!.pages;
  await projects.setRole(A, MEMBER_ID, 'Editor');

  expect(await answerOf(them, A)).toEqual(A_IDS);
  await expect(them.workbench.saveAsProductButton()).toBeEnabled();
  await expect(them.workbench.saveAsProductReason()).toHaveCount(0);
  await them.products.saveCurrentQueryAsProduct({ project: A, name: 'pb1_editor_papers', accessMode: 'VIRTUAL' });
  await them.products.goto(A);
  await expect(them.products.row('pb1_editor_papers')).toBeVisible();
});

test('4. B holds a class of the same name over other rows; each project answers its own, and B\'s promote leaves A alone', async ({
  versions, workbench,
}) => {
  const them = member!.pages;

  const aVersionsBefore = await test.step('A\'s versions before B exists', async () => {
    await workbench.goto();
    await workbench.useProject(A);
    await versions.goto();
    return versions.list();
  });
  expect(aVersionsBefore).toEqual(['v1 ACTIVE']);

  await test.step('The second person creates B over other papers and promotes its schema', async () => {
    await buildSchema(them, B, 'curated_papers.csv');
  });

  await test.step('Each workbench answers with its own project\'s rows', async () => {
    expect(await answerOf(them, B)).toEqual(B_IDS);
    expect(await answerOf(them, A)).toEqual(A_IDS);
  });

  await test.step('A, read by its admin, is unchanged: the same versions and the same answer', async () => {
    await workbench.goto();
    await workbench.useProject(A);
    await versions.goto();
    expect(await versions.list()).toEqual(aVersionsBefore);
    await workbench.goto();
    await workbench.useProject(A);
    await workbench.run(QUERY);
    expect([...(await workbench.column('paper_id'))].sort()).toEqual(A_IDS);
  });
});
