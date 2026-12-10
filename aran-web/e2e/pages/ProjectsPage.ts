import type { Locator, Page } from '@playwright/test';
import { expect } from '@playwright/test';

export class ProjectsPage {
  constructor(private readonly page: Page) {}

  async goto(): Promise<void> {
    await this.page.goto('/projects');
    await expect(this.page.getByTestId('projects-new-button')).toBeVisible();
  }

  async create(name: string, description: string): Promise<void> {
    // The server refuses no project name, so a create is not idempotent by itself: a retried
    // test would make a second project of the name, and every name-keyed locator of the suite
    // would then match two rows. A project of this name already in the list is the one an
    // earlier attempt made, and it is used as it is.
    const rows = this.page.locator('[data-testid^="projects-row-"]');
    await expect(rows.first().or(this.page.getByText('No projects found'))).toBeVisible({ timeout: 30_000 });
    if ((await this.page.getByTestId(`projects-row-${name}`).count()) > 0) return;

    await this.page.getByTestId('projects-new-button').click();
    await this.page.getByTestId('projects-name-input').fill(name);
    await this.page.getByTestId('projects-description-input').fill(description);
    await this.page.getByTestId('projects-submit').click();

    // Unlike the repositories table (which aggregates across every project and
    // therefore needs the project+type pinned explicitly, see RepositoriesPage),
    // this view is scoped to one tenant, and the suite gives each project of a
    // spec a name of its own (the check above keeps a retry from making a
    // second), so the name-keyed testid is one row. It only renders once the
    // create POST has actually succeeded (a failed create leaves the dialog open
    // with formError set, never reaching the table), so a bare visibility check
    // on it is not inert here.
    await expect(this.page.getByTestId(`projects-row-${name}`)).toBeVisible();
  }

  /**
   * The names of the projects the person sees, once the list has loaded: a row, or the empty
   * list's "No projects found" — never the loading state, which would read as an empty list.
   */
  async names(): Promise<string[]> {
    await this.goto();
    const rows = this.page.locator('[data-testid^="projects-row-"]');
    await expect(rows.first().or(this.page.getByText('No projects found'))).toBeVisible({ timeout: 30_000 });
    return rows.evaluateAll((els) => els.map((el) => el.getAttribute('data-testid')!.replace(/^projects-row-/, '')));
  }

  /** The caller's standing in a project as the list says it ("Admin", "Viewer", …). */
  role(name: string): Locator {
    return this.page.getByTestId(`projects-role-${name}`);
  }

  /**
   * Open a project's panel from the list and return the project's id, read off the address the
   * panel is opened at (`?project=<id>`) rather than off any API.
   */
  async open(name: string): Promise<string> {
    await this.goto();
    await this.page.getByTestId(`projects-open-${name}`).click();
    await expect(this.page.getByTestId('project-members')).toBeVisible();
    const id = new URL(this.page.url()).searchParams.get('project');
    expect(id, `the panel of ${name} names no project in the address`).toBeTruthy();
    return id!;
  }

  /**
   * Add someone to a project with a role, as one who manages its members. The person is chosen
   * by user id (the option's value), never by position; the role by its label. Done when the
   * person's own line is among the members and no refusal is showing.
   */
  async addMember(project: string, userId: string, role: ProjectRoleLabel): Promise<void> {
    await this.open(project);
    const section = this.page.getByTestId('project-members');
    await section.getByLabel(`Add a member to ${project}`).selectOption(userId);
    await section.getByLabel(`Role for the new member of ${project}`).selectOption({ label: role });
    await section.getByRole('button', { name: 'Add', exact: true }).click();
    await expect(section.getByTestId(`project-member-${userId}`)).toBeVisible();
    await expect(section.getByRole('alert')).toHaveCount(0);
  }

  /**
   * Change a member's role; done when the line reads the new role, enabled again, with no refusal.
   * The select is found inside the member's own line, by user id: the name it is labelled with is
   * the one the person's sign-in last reported, which need not be the name the seed wrote.
   */
  async setRole(project: string, userId: string, role: ProjectRoleLabel): Promise<void> {
    await this.open(project);
    const section = this.page.getByTestId('project-members');
    const select = section.getByTestId(`project-member-${userId}`).getByRole('combobox', { name: /^Role of / });
    await select.selectOption({ label: role });
    await expect(select).toHaveValue(role.toUpperCase());
    await expect(select).toBeEnabled();
    await expect(section.getByRole('alert')).toHaveCount(0);
  }
}

export type ProjectRoleLabel = 'Viewer' | 'Editor' | 'Admin';
