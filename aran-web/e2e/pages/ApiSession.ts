import type { APIResponse, Page } from '@playwright/test';

/**
 * Requests made as the page's signed-in person, through the page's own request context.
 *
 * The session's token lives only in keycloak-js's memory, never in a cookie or in storage, so a
 * bare `page.request` call goes out with no Authorization header and gets a bodyless 401. The
 * token is asked of the page itself: importing the module URL the app already loaded resolves to
 * the same keycloak-js instance, so this is the current session's own token, not a second login.
 */
export class ApiSession {
  constructor(private readonly page: Page) {}

  private async headers(): Promise<Record<string, string>> {
    const token = await this.page.evaluate(async () => {
      // A computed specifier: tsc would resolve a literal one against this project's own module
      // graph, where a root-relative /src/… URL does not exist; it exists only in the dev server.
      const keycloakModulePath = '/src/services/keycloak.ts';
      const { ensureFreshToken } = await import(keycloakModulePath);
      return ensureFreshToken() as Promise<string | undefined>;
    });
    if (!token) throw new Error('the page has no signed-in session to send a request as');
    return { Authorization: `Bearer ${token}` };
  }

  async post(url: string, data: unknown): Promise<APIResponse> {
    return this.page.request.post(url, { headers: await this.headers(), data });
  }
}
