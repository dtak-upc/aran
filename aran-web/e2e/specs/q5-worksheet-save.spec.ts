import { test, expect, specUser } from '../fixtures';
import { WorkbenchPage } from '../pages/WorkbenchPage';
import { storageStatePath } from '../stack/specUsers';

test.use(specUser('q5'));

/**
 * Q5 — saved worksheets (audit §4.3 S9, W-B9; UI Tier B3). A worksheet saved to a project outlives
 * the browser's own copy: it survives a reload, comes back whole from the project's list after the
 * tabs on screen are replaced, and a save names the version it edited — so a save from a second
 * browser that got there first is answered with a choice, never a silent overwrite.
 *
 * No promote is needed: the editor and Save work with nothing promoted (audit §4.1 correction 1),
 * and a worksheet is text and run metadata, never rows. The spec creates its own project.
 *
 * What is asserted is read off attributes and the editor's document (`data-state`, `data-title`,
 * `editorText()`), not copy — except the version in the status line, which is the thing saved.
 */

const PROJECT = 'q5-proj';
const FIRST = 'SELECT Paper.title FROM Paper';
const SECOND = 'SELECT Paper.title, Paper.year FROM Paper';
const THEIRS = 'SELECT Paper.year FROM Paper';
const MINE = 'SELECT Paper.venue FROM Paper';

test('a worksheet saved to a project survives a reload, reopens from the list, and a stale save asks', async ({
  projects, workbench, page, browser,
}) => {
  await test.step('Create a project to save into', async () => {
    await projects.goto();
    await projects.create(PROJECT, 'saved worksheets');
  });

  await test.step('Type a query and save the tabs as a worksheet in the project', async () => {
    await workbench.goto();
    await workbench.fill(FIRST);
    expect((await workbench.worksheet()).state).toBe('scratch');
    await workbench.saveWorksheetAs('Monthly papers', PROJECT);
    expect(await workbench.worksheet()).toEqual({ state: 'saved', title: 'Monthly papers' });
    expect(await workbench.worksheetStatus()).toContain('Saved · v1');
  });

  await test.step('A reload keeps the worksheet, bound and unchanged', async () => {
    await page.reload();
    await expect(page.getByTestId('oql-editor')).toBeVisible();
    await expect.poll(() => workbench.editorText()).toBe(FIRST);
    expect(await workbench.worksheet()).toEqual({ state: 'saved', title: 'Monthly papers' });
  });

  await test.step('It is on the server: replace the tabs, then reopen it from the project\'s list', async () => {
    await workbench.newWorksheet();
    await expect.poll(() => workbench.editorText()).toBe('');
    expect(await workbench.savedWorksheetTitles()).toEqual(['Monthly papers']);
    await workbench.openSavedWorksheet('Monthly papers');
    await expect.poll(() => workbench.editorText()).toBe(FIRST);
  });

  await test.step('An edit is an unsaved change; Ctrl+S saves it as the next version', async () => {
    await workbench.fill(SECOND);
    await expect(page.getByTestId('wb-ws-chip')).toHaveAttribute('data-state', 'changed');
    expect(await workbench.saveWorksheetWithKeyboard()).toBe('saved');
    expect(await workbench.worksheetStatus()).toContain('Saved · v2');
  });

  await test.step('A second browser saves first; this one\'s save is answered with "Save mine as a copy"', async () => {
    const other = await browser.newContext({
      storageState: storageStatePath('q5'),
      baseURL: test.info().project.use.baseURL,
    });
    try {
      const secondPage = await other.newPage();
      const second = new WorkbenchPage(secondPage);
      await second.goto();
      // A fresh browser has no active project yet: pick the one the worksheet is saved in.
      await second.selectWorksheetProject(PROJECT);
      await second.openSavedWorksheet('Monthly papers');
      await expect.poll(() => second.editorText()).toBe(SECOND);
      await second.fill(THEIRS);
      // As in step 5: wait for the edit to read as unsaved, or the keyboard save's "saved" could
      // be the chip from before the fill on a slow runner.
      await expect(secondPage.getByTestId('wb-ws-chip')).toHaveAttribute('data-state', 'changed');
      expect(await second.saveWorksheetWithKeyboard()).toBe('saved');
      expect(await second.worksheetStatus()).toContain('Saved · v3');
    } finally {
      await other.close();
    }

    await workbench.fill(MINE);
    // The chip must read "changed" before the save, as in step 5: saveWorksheetWithKeyboard settles
    // on the conflict OR a "saved" chip, and the chip from before the fill would match at once.
    await expect(page.getByTestId('wb-ws-chip')).toHaveAttribute('data-state', 'changed');
    expect(await workbench.saveWorksheetWithKeyboard()).toBe('conflict');
    await page.getByTestId('wb-ws-save-copy').click();
    await expect(page.getByTestId('wb-ws-conflict')).toHaveCount(0);
    expect(await workbench.worksheet()).toEqual({ state: 'saved', title: 'Monthly papers (my copy)' });
    await expect.poll(() => workbench.editorText()).toBe(MINE);
    // The copy reaches the list through a refresh the save starts; read it until it has arrived.
    await expect.poll(async () => [...(await workbench.savedWorksheetTitles())].sort())
      .toEqual(['Monthly papers', 'Monthly papers (my copy)']);
  });

  await test.step('Theirs is untouched: opening it shows what the second browser saved', async () => {
    await workbench.openSavedWorksheet('Monthly papers');
    await expect.poll(() => workbench.editorText()).toBe(THEIRS);
    expect(await workbench.worksheetStatus()).toContain('v3');
  });
});
