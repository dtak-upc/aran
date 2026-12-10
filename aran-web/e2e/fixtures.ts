import { test as base } from '@playwright/test';
import type { Browser, BrowserContext, Page } from '@playwright/test';
import { secondStorageStatePath, storageStatePath, type SecondPersonId } from './stack/specUsers';
import { ProjectsPage } from './pages/ProjectsPage';
import { RepositoriesPage } from './pages/RepositoriesPage';
import { DatasetsPage } from './pages/DatasetsPage';
import { AlignmentsPage } from './pages/AlignmentsPage';
import { DriftPage } from './pages/DriftPage';
import { WorkbenchPage } from './pages/WorkbenchPage';
import { ProductsPage } from './pages/ProductsPage';
import { Journey } from './pages/Journey';
import { JobsDrawerPage } from './pages/JobsDrawerPage';
import { VersionsPage } from './pages/VersionsPage';
import { ClassesPage } from './pages/ClassesPage';
import { ApiSession } from './pages/ApiSession';

/**
 * Binds a spec to its own Keycloak user, hence its own tenant. The schema
 * graph is per-tenant, so this is what keeps specs from overwriting each
 * other's promoted schema — and what lets them run in parallel.
 *
 *   test.use(specUser('a1'));
 */
export function specUser(specId: string): { storageState: string } {
  return { storageState: storageStatePath(specId) };
}

export type AranPages = {
  projects: ProjectsPage;
  repositories: RepositoriesPage;
  datasets: DatasetsPage;
  alignments: AlignmentsPage;
  drift: DriftPage;
  workbench: WorkbenchPage;
  products: ProductsPage;
  journey: Journey;
  jobs: JobsDrawerPage;
  versions: VersionsPage;
  classes: ClassesPage;
  api: ApiSession;
};

/** Every page object over one page: for a second person's page, which the fixtures do not cover. */
export function aranPages(page: Page): AranPages {
  const projects = new ProjectsPage(page);
  const repositories = new RepositoriesPage(page);
  const datasets = new DatasetsPage(page);
  return {
    projects, repositories, datasets,
    alignments: new AlignmentsPage(page),
    drift: new DriftPage(page),
    workbench: new WorkbenchPage(page),
    products: new ProductsPage(page),
    journey: new Journey(projects, repositories, datasets),
    jobs: new JobsDrawerPage(page),
    versions: new VersionsPage(page),
    classes: new ClassesPage(page),
    api: new ApiSession(page),
  };
}

/**
 * A browser of its own for a spec's second person (`SECOND_PEOPLE`), signed in as them: an
 * organisation MEMBER, not an owner, in the spec's tenant. The caller closes `context`.
 */
export async function secondPerson(browser: Browser, specId: SecondPersonId, baseURL: string | undefined): Promise<{
  context: BrowserContext; page: Page; pages: AranPages;
}> {
  const context = await browser.newContext({ storageState: secondStorageStatePath(specId), baseURL });
  const page = await context.newPage();
  return { context, page, pages: aranPages(page) };
}

export const test = base.extend<AranPages>({
  projects: async ({ page }, use) => {
    await use(new ProjectsPage(page));
  },
  repositories: async ({ page }, use) => {
    await use(new RepositoriesPage(page));
  },
  datasets: async ({ page }, use) => {
    await use(new DatasetsPage(page));
  },
  alignments: async ({ page }, use) => {
    await use(new AlignmentsPage(page));
  },
  drift: async ({ page }, use) => {
    await use(new DriftPage(page));
  },
  workbench: async ({ page }, use) => {
    await use(new WorkbenchPage(page));
  },
  products: async ({ page }, use) => {
    await use(new ProductsPage(page));
  },
  journey: async ({ projects, repositories, datasets }, use) => {
    await use(new Journey(projects, repositories, datasets));
  },
  jobs: async ({ page }, use) => {
    await use(new JobsDrawerPage(page));
  },
  versions: async ({ page }, use) => {
    await use(new VersionsPage(page));
  },
  classes: async ({ page }, use) => {
    await use(new ClassesPage(page));
  },
  api: async ({ page }, use) => {
    await use(new ApiSession(page));
  },
});

export { expect } from '@playwright/test';
