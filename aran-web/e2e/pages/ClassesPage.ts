import type { Locator, Page } from '@playwright/test';

/** An integrated class's page (`/classes/<name>`), read from the working project's schema. */
export class ClassesPage {
  constructor(private readonly page: Page) {}

  async gotoClass(name: string): Promise<void> {
    await this.page.goto(`/classes/${encodeURIComponent(name)}`);
  }

  /** What the page shows instead of a class: no project to read, no schema, or no such class. */
  state(): Locator {
    return this.page.getByTestId('class-page-state');
  }
}
