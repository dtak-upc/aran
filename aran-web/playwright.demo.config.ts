import { defineConfig, devices } from '@playwright/test';
import { FAKE_KEYCLOAK_ORIGIN } from './e2e/demo/fakeKeycloak';

/**
 * Demo-mode browser checks: the real SPA on a `VITE_DEMO` dev server, signed in by a stand-in
 * OpenID provider (`e2e/demo/fakeKeycloak.ts`), with no Docker, no Keycloak and no backend.
 *
 *   npx playwright test -c playwright.demo.config.ts
 *
 * This is NOT the e2e suite (`playwright.config.ts`, `make e2e`): the demo world's rows are
 * fabricated and it never produces a real engine error, so nothing here is evidence about the
 * engine. It is for what the demo CAN show — the SPA's own behaviour driven through the real page
 * objects in `e2e/pages` — and it is where UI Tier B0 ran the CodeMirror go/no-go
 * (`e2e/demo/cm-gonogo.spec.ts`). The default port avoids the dev (5173) and e2e (5273) servers;
 * `ARAN_DEMO_PORT` moves it.
 */
const PORT = Number(process.env.ARAN_DEMO_PORT) || 5287;

export default defineConfig({
  testDir: './e2e/demo',
  timeout: 60 * 1000,
  expect: { timeout: 10 * 1000 },
  workers: 1,
  reporter: [['list']],
  // A stray test.only would otherwise pass CI by running that one test.
  forbidOnly: !!process.env.CI,
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: `npx vite --port ${PORT} --strictPort --host 127.0.0.1`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 120 * 1000,
    env: {
      VITE_DEMO: 'true',
      VITE_KEYCLOAK_URL: FAKE_KEYCLOAK_ORIGIN,
      // A non-demo identity's /api calls are answered by the spec's page.route; anything that
      // slips past it must not reach a real backend or Keycloak on the dev ports.
      VITE_API_TARGET: 'http://127.0.0.1:9',
      VITE_AUTH_TARGET: 'http://127.0.0.1:9',
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
