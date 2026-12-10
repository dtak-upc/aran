import { chromium } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import { BASE_URL } from './ports';
import {
  SECOND_PEOPLE, SPEC_IDS, STATE_DIR, SPEC_PASSWORD, secondStorageStatePath, secondUsernameFor,
  storageStatePath, usernameFor,
} from './specUsers';
import { LoginPage } from '../pages/LoginPage';

/**
 * Log every spec user in once and persist its session. Specs then start
 * authenticated; only auth.spec.ts drives the real form. Fourteen Keycloak
 * redirect round-trips per run is pure overhead and the flakiest step we have.
 */
export async function authenticateAll(): Promise<void> {
  mkdirSync(STATE_DIR, { recursive: true });
  const browser = await chromium.launch();

  const logins = [
    ...SPEC_IDS.map((specId) => ({ username: usernameFor(specId), state: storageStatePath(specId) })),
    ...SECOND_PEOPLE.map((specId) => ({
      username: secondUsernameFor(specId), state: secondStorageStatePath(specId),
    })),
  ];
  try {
    for (const { username, state } of logins) {
      const context = await browser.newContext({ baseURL: BASE_URL });
      const page = await context.newPage();
      await new LoginPage(page).login(username, SPEC_PASSWORD);
      await context.storageState({ path: state });
      await context.close();
    }
    console.log(`[e2e] saved ${logins.length} authenticated sessions`);
  } finally {
    await browser.close();
  }
}
