# aran-web

The Aran web client: a React 19 and TypeScript single-page app built with Vite.
It is the only frontend. It talks to the Aran backend, and to Keycloak to sign in.

## Run

```bash
npm install
npm run dev        # http://localhost:5173, needs the backend and Keycloak (make all from the repo root)
npm run dev:demo   # read-only tour over canned data. Sign in as demo / demo
```

`npm run dev` proxies `/api` to the backend on `http://localhost:8081` (override with
`VITE_API_TARGET`) and signs in through Keycloak on `http://localhost:8080`. Demo mode
needs no Aran backend: it answers requests from an in-browser scenario and refuses
writes. It still signs in through the development Keycloak, so start that first
(`docker compose up -d keycloak` from the repository root).

## Scripts

| Command | What it does |
| --- | --- |
| `npm run build` | Type-check and build for production. |
| `npm run lint` | ESLint. |
| `npm test` | Unit and component tests (Vitest; see [Tests](#tests)). |
| `npm run test:e2e` | Browser end-to-end suite (Playwright). See [`e2e/README.md`](e2e/README.md). |
| `npm run generate:api` | Write `src/services/openapi.d.ts` from `http://localhost:8080/v3/api-docs`, for cross-checking a contract. Do not commit the file. |

## Tests

`npm test` runs Vitest with two projects (`vite.config.ts`):

| Project | Files | Environment | Use it for |
|---|---|---|---|
| `unit` | `src/**/*.test.ts(x)` | Node, no DOM | pure logic, and markup a component renders once (`renderToStaticMarkup`) |
| `dom` | `src/**/*.dom.test.ts(x)` | jsdom + Testing Library + MSW | a component that fetches, reacts to clicks and keys, or changes state over time |

Run one with `npx vitest run --project dom` (or `unit`). The browser suite (`make e2e`, Playwright)
is a third layer; neither Vitest project replaces it. A fourth, the demo-mode browser checks below,
runs the real SPA in Chromium without Docker. `./scripts/validate.sh` runs it after the build, lint
and Vitest, in both modes; with no Playwright Chromium installed it prints a `SKIPPED:` line naming
what is missing and carries on.

### Component tests (`*.dom.test.tsx`)

A component test mounts the real component over the real `src/services/api.ts` (and its transport,
`src/services/http.ts`) and answers `/api` at the network boundary with [MSW](https://mswjs.io/).
`src/test/domSetup.ts` does the wiring for every file in the project:

- jsdom, the jest-dom matchers (`toBeVisible`, `toHaveTextContent`, …) and Testing Library's
  `cleanup` after each test; `localStorage`/`sessionStorage` are cleared too.
- Keycloak is mocked: `ensureFreshToken` returns a token and `tokenParsed` names a non-demo user,
  so requests go through `fetch` and never through the in-browser demo interceptor.
- One shared MSW server (`src/test/server.ts`) with **no default handlers**. An `/api` call the
  test did not answer fails the test after it runs, naming the call — a forgotten stub is an error,
  never an empty list that looks like a result.

A test adds handlers with `server.use(...)`; they are reset after it. `src/test/handlers.ts` has
the wire shapes:

```tsx
import { expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { EditorView } from '@codemirror/view'
import { server } from '@/test/server'
import { operatorFailure, operatorOk, queryEngine } from '@/test/handlers'
import { OqlPlanView } from '@/views/OqlPlanView'
import { withQueryClient } from '@/test/withQueryClient'

it('no schema promoted: Run still sends the text, and the refusal is shown', async () => {
  const engine = queryEngine({
    catalog: () => operatorOk({}), // no catalog payload: nothing promoted
    'run-oql': () => operatorFailure('NO_SCHEMA', 'no active global schema'),
  })
  server.use(engine.handler)
  const user = userEvent.setup()
  render(withQueryClient(<MemoryRouter><OqlPlanView /></MemoryRouter>))

  // The editor is CodeMirror, its own lazy chunk: find it, then type through its view.
  const editor = await screen.findByTestId('oql-editor')
  const view = EditorView.findFromDOM(editor)!
  view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: 'SELECT X.y FROM X' }, userEvent: 'input' })
  await user.click(screen.getByTestId('oql-run'))

  expect(await screen.findByTestId('oql-error')).toHaveTextContent('no active global schema')
  expect(engine.calls.at(-1)).toEqual({ operation: 'run-oql', parameters: { oql: 'SELECT X.y FROM X' } })
})
```

(The same test, with the rest of the workbench's contract, runs in
`src/components/workbench/e2eContract.dom.test.tsx`.)

- `queryEngine({ <operation>: (parameters) => Response })` answers
  `POST /api/operators/query-engine/invoke` per operation and records every call in order
  (`calls`), so a test can assert which text ran. An operation with no answer is a 500 that
  names it.
- `queryEngineOverride({ <operation>: … })` is the same over `demoWorld()` (below): an operation
  it does not answer falls through to the demo, so a test changes one answer of the scenario. It
  records every call that reaches it.
- `operatorOk(data)` / `operatorFailure(code, message)` are an operator's 200 and 422 bodies.
- `topBarProbes()` answers what the top bar reads on mount — both health probes up, no jobs — for
  a test that renders a shell.
- For any other route, use MSW directly: `http.get('/api/projects', () => HttpResponse.json([...]))`.
- `demoWorld()` answers every `/api` call from the demo scenario (`services/demo/`), the same
  answers the `VITE_DEMO` build shows in the browser. Use it when a test needs a whole, consistent
  tenant rather than two endpoints.
- `summaryFixture(over)` (`src/test/summary.ts`) and `licenseFixture(over)` (`src/test/license.ts`)
  are a whole dashboard summary and licence with the fields a test cares about set over them.

Conventions:

- Query the way the e2e page objects do — by `data-testid` for the contracts in `e2e/pages`, by
  role and accessible name otherwise (`getByRole('button', { name: 'Run' })`). A test that finds a
  control by role is also an accessibility check.
- `userEvent.setup()` for clicks and keys. To mirror Playwright's `fill()` on the worksheet's
  CodeMirror editor (one input with the whole text, not typing), find its view with
  `EditorView.findFromDOM(screen.getByTestId('oql-editor'))` and dispatch a change covering the
  document — `fillEditor(text)` in `src/test/workbench.tsx`; for any other field,
  `fireEvent.change(el, { target: { value } })`. jsdom has no layout, so key-by-key typing and
  completion lists are the demo browser checks' job (below).
- Each keystroke in a browser is its own event and React renders between them; a test that
  dispatches an edit and at once presses a key should first wait for something the edit shows.
- `src/components/workbench/worksheet.dom.test.tsx` drives the worksheet's own behaviour — tabs,
  the Run menu, the panel, the builder sheet.
- `src/test/workbench.tsx` is the workbench harness: `mountWorkbench()` renders it as the example
  above does and returns `userEvent.setup()` once the editor and the schema list's `Int_acm` are on
  screen (`{ waitForClass }` names another class, or `false` waits for the editor alone);
  `editorView()`, `fillEditor(text)` and `editorText()` drive the editor; `checkOqlOk()` is a
  `check-oql` answer with nothing to report.
- Assert what the user sees, not component internals; no snapshot files.
- `src/components/workbench/e2eContract.dom.test.tsx` is the worked example: the workbench's
  e2e contract (`e2e/pages/WorkbenchPage.ts`) driven in jsdom.
- A view that reads server state needs a query client: `withQueryClient(ui)` (a fresh one per
  call), or `<QueryProvider client={createQueryClient()} channel={null}>` when the test is about
  invalidation (below). `renderToStaticMarkup` tests need it too.
- A view that reads or writes the address: `renderAt(path, [[pattern, element], …])`
  (`src/test/routing.tsx`) mounts the routes at `path` under a query client, each element with
  `Address` (`src/test/Address.tsx`) beside it — the path and query as text in
  `data-testid="address"`, to assert where a click went or what a view keeps in the URL.
- An accessibility check is `expect(await axeViolations()).toEqual([])` (`src/test/axe.ts`): every
  axe rule but colour contrast (jsdom has no layout; the token-contrast tests hold the pairs) and
  `region` (the app shell's), over the document or the container passed in.
- `deferred()` and `slowBody(first, second, held)` (`src/test/async.ts`, DOM-free, so the unit
  tests use them too) hold an answer or a download's second chunk until the test lets it go;
  `stubClipboard(writeText | undefined)` (`src/test/clipboard.ts`) is the Clipboard API, or a
  browser without it.

## Server state: the query cache

What a view lists — repositories, datasets, products, schema versions, the dashboard summary, the
workbench's catalog, the project list behind `stores/projectsStore` — lives in one TanStack Query
client (`src/services/queryClient.ts`, mounted by `QueryProvider` around the router; UI Tier C7,
the D8 decision). Zustand keeps UI state and the jobs a tab follows.

- **Reading.** `src/services/queries.ts` defines each resource once (key + `api.ts` call);
  `src/hooks/queries.ts` has the hooks views use. Lists default to `staleTime: 0`: a return visit
  paints the last answer and re-reads underneath (stale-while-revalidate), it never skips the read.
  `retry: false` and `networkMode: 'always'` — `http.ts` decides what a failure is (a browser
  that reports itself offline does not pause the read behind a spinner), and each list has its
  own Retry.
- **Invalidating.** Never from the view that made a change. `lib/cacheInvalidation.ts` is the one
  table of what goes stale, fed by three things: a write announces its change from `http.ts`
  (`request(..., { changes: 'sources' | 'products' | 'schema' })`); a job reaching a terminal
  state in `stores/jobsStore`; and either of those in another tab of the browser (a
  `BroadcastChannel`). A write that landed is announced once and a refused one (4xx) not at all.
  One whose outcome the tab cannot know — no answer, past its deadline, a 5xx — is announced at
  once and again 30 s later (`LATE_WRITE_REREAD_MS`): the first re-read usually lands before a
  late commit, so it does not by itself catch one; a write that commits later than the second is
  seen at the next mount or focus re-read, or by the page's own "did it land?" check (Schema
  versions' promote). A new write that changes a listed resource adds `changes:` to its request;
  a new job type adds a row to the table.
- **Workspace-wide reads.** The Repositories, Datasets, project-detail and Alignments lists read
  `GET /api/repositories` and `GET /api/datasets` once each and join them (`lib/listLoads.ts`) —
  never one request per project or repository. A return to the tab re-reads them only once their
  last answer is 30 s old (`WORKSPACE_FOCUS_REREAD_MS`): the dataset read loads every dataset's
  profiles server-side. Mounts, writes and jobs re-read them regardless.

### Demo-mode browser checks (`playwright.demo.config.ts`)

`npx playwright test -c playwright.demo.config.ts` starts a `VITE_DEMO` dev server on port 5287
(`ARAN_DEMO_PORT` moves it) and drives the real SPA in Chromium with no Docker, no Keycloak and no
backend: `e2e/demo/fakeKeycloak.ts` answers the OpenID endpoints of a host that does not resolve,
and `openDemoSession(page, identity)` (`e2e/demo/demoSession.ts`) signs in, marks the guided tours
seen and answers the status probes. As the `demo` identity the demo world answers `/api` inside the
page; as any other identity `/api` goes through `fetch` and the spec answers it with `page.route`.
Specs use the page objects in `e2e/pages`, unchanged. `openDemoSession(page, identity, { anonymous: true })`
starts signed out — the stand-in provider's silent check answers `login_required` and the sign-in
page's button is what signs `identity` in — for checks of the front door (`e2e/demo/c6-front-door.spec.ts`).
A demo build never asks `GET /api/auth/policy`, so the first-run card is not reachable on this server;
its tests are `LoginView.dom.test.tsx`'s.

It is not the e2e suite: the demo world fabricates rows and never fails like the engine, so a pass
here says the SPA behaves, not that a query is right. `e2e/demo/cm-gonogo.spec.ts` (UI Tier B0's
CodeMirror go/no-go, kept since B1a as the regression check of the editor that shipped) is the
first user.

## One component per pattern (UI Tier C4)

Reach for these before writing a second copy (UI audit J8-F20); each has Testing Library tests
for its keyboard and focus contract beside it.

| Pattern | Use | Contract |
|---|---|---|
| Modal, side sheet | `components/ui/Dialog` (`variant="sheet"`, `align="top"`, `initialFocusRef`) | role=dialog, Escape, focus in and back (only when focus went with the panel: a page that took focus since keeps it), Tab wraps; the backdrop is always `fixed inset-0 z-50` |
| A name beside an icon | `components/ui/FixedTip` (`useFixedTip`) | shown on hover and keyboard focus, Escape dismisses, the pointer can move onto it without it closing (WCAG 1.4.13), `aria-hidden` (the control already has its name); never a `title`, which shows on neither focus nor touch |
| Confirmation | `useConfirm()` / `components/ui/ConfirmDialog` | consequences; `impact` (what it reaches, checked while open); `typeToConfirm` / `escalateTo` |
| A form in a dialog | `components/ui/FormDialog` (`FormDialogHeader`, `FieldLabel`, `FIELD_INPUT` / `FIELD_INPUT_FOCUSABLE`, `DialogCancelButton`, `DialogPrimaryButton`), `hooks/useDismissGuard` | a named Close in the title bar, disabled while a save, test or upload runs; every field's label tied to it by `htmlFor`; the primary button's spinner while busy; Escape, a click outside or Cancel on an edited form asks before discarding it |
| Anchored panel | `components/ui/Popover` | non-modal role=dialog; Escape returns focus; outside press and Tab out close; `close()` before opening a dialog |
| Action menu | `components/ui/Menu` (`WbMenu` is its workbench skin) | APG menu button: arrows, Home/End, typeahead, Escape |
| Data table | `components/ui/Table` (`DataTable` adds a list page's chrome) | `aria-sort`, a heading's `title` for what its label is too short to say (an estimate, a roll-up), `aria-sort` also over rows the caller orders itself (`presorted`: a locale's collation, a row kept last whatever the sort) with a heading that can say what a press will do (`sortTitle`), arrow keys between rows' `data-row-primary` controls (a link, or the checkbox of a list picked by checkboxes — a text field keeps its arrows; a disabled one gives way to the row's first enabled control that does not keep them, and a row with none is passed over), a row's state class and `data-*` facts (`getRowAttributes` — never its testid, which is `getRowTestId`'s alone), the `<table>`'s own `id` and `testId` for what finds the table rather than a row (a tour anchor, a test's `getByTestId`), a detail row under a row that follows it through a sort and that the arrow keys pass over (`renderDetail`), a full-width line saying why it is empty (`empty`), pinned columns that leave the rest of the row a window to scroll in: `sticky: 'right'` actions at every width, or **from 768 px** when the table also pins a name, and a `sticky: 'left'` name **from 1024 px**, bounded at 22 rem (below it nothing but the actions is pinned, and what must stay with the name — a status, a failure, a Retry — goes in the name's own cell, wrapping under the name, as the datasets list does); the table is its own positioned scroll box (UI Tier D1), so a table that keeps its headings on screen takes `stickyHeader` with its height bound on that box (`scrollBoxClassName="max-h-72"`), never on a div around it — the headings stick to the nearest scroll box, and a wrapper's would let them scroll away with the rows |
| Notices | `components/ui/Toast`, timed by `hooks/useToast` | polite success that hides; an error that stays |
| Tabs | `components/ui/Tabs` (`TabList`, `TabPanel`) | APG tabs: roving tabindex, arrows wrap, Home/End, automatic activation; the panel is named by its tab. The object pages and the workbench (result tabs, side panel — in their own skin via `tabClassName`) share it; an object page's sections keep the anatomy order (`lib/objectAnatomy`, held by `test/anatomy`) |
| Object page | `components/objectPage/ObjectPage`, `hooks/useObjectTab`, `lib/objectAnatomy` (UI Tier C1) | header (kind, name, status, actions, back) over routed tabs in the anatomy's order — Overview, Schema, Preview, Used by, Access, History; the open tab is `?tab=`, default removed; dataset, repository, class and product pages use it |
| Page state in the URL | `hooks/useUrlState` (`useUrlChoice`, `searchWith`) | replace, not push; defaults removed; other parameters kept — for clicks only |
| A text box in the URL | `hooks/useUrlState`'s `useUrlText` | local text, address written once typing pauses; a box driven by the URL alone drops keys to the router's transitions (test with `test/typeFast`, not user-event) |
| Page names | `lib/routes.ts`, `hooks/useDocumentTitle`; `lib/navigation.ts` (`WORKSPACE_NAV`) for the rail and the palette | the title, crumbs and hidden h1 read it, and the rail's links and the palette's pages are one list named from it; `usePageObject(name)` names an open object; a screen outside the shell titles its own tab |
| Theme | `lib/theme.ts` (`useTheme`, `useThemePreference`) | Light / Dark / System; only a choice is stored (`aran.ui.theme`) |
| A line to copy | `components/ui/CopyLine`, and `CopyButton` beside a value (both over `hooks/useCopyOutcome` and `lib/clipboard`'s `copyText`) | the text is selectable by itself; the button says "Copied" only when the clipboard took it, else says it could not copy and leaves the text to select, in a status region mounted from the start |
| Status chip | `components/ui/Chip` (`chipTones.ts`; `lib/statusTone` for a dataset's state) | a tone is a skin token pair, 11 px at the smallest, always with a word in it; never a hand-rolled chip with a palette colour (D2) |
| A time, a count, a duration | `lib/format.ts` (`formatDateTime`, `formatAsOf`, `formatRelative`, `formatCount`, `formatEstimate`, `formatDuration`…) and `components/ui/Time` | the one place that formats; `eslint.config.js` bans `toLocale*String`, `getHours` and `Intl.*Format` everywhere else; every time says its zone, an estimate says `~`, a missing number is a dash (D3) |
| How the shell fits the window | `lib/layout.ts` (`BREAKPOINTS`, `useShellMode`, `APP_MIN_WIDTH`); `components/IconRail` renders the full rail, the icon rail and the drawer | labelled rail from 1280 px, icon rail from 768 px, drawer below (a Close button, Escape, a followed link and any route change close it); 320 px is the declared minimum (`--app-min-width`); no page's main column scrolls sideways, a table scrolls inside its own box (D1) |
| Pages before the workspace (UI Tier C6) | `components/frontdoor` (`BrandMark`, `ThemeToggle`, `FrontDoorFrame`; `FirstRunCard`, `DemoNotice`, `NoOrganization`, `SignInFailureNotice`) | one brand and one theme switch; the first-run card appears on the server's say-so (`hooks/useFirstRunPending`: `unknown` is its own answer, never a polite "no"); a sign-in that cannot start says why, wherever it starts (`hooks/useSignIn` + `lib/signInFailure`: the sign-in page and the session-ended dialog and banner share one answer; the button is `aria-disabled`, never `disabled`) |
| Bytes on the move | `components/ui/TransferBar`, `lib/transfer.ts` (UI Tier D5) | one bar for every upload and download: a `progressbar` whose words are its `aria-valuetext`; no known total is indeterminate, never a guessed percentage; a screen reader hears tenths and phase changes, not every chunk; the button says what it does — "Cancel upload" before the last byte, "Stop waiting" after it (D7: the server's work is never cancelled) |
| A licence's standing and refusals | `lib/licence.ts` (`licenceRefusal`, `licenceStanding`), `components/LicenseBanner` (UI Tier D7) | a 402 reads as one sentence with the numbers and the way on, wherever an `ApiError` shows; both shells say read-only (to everyone) or an expiry coming up (to the owner) before a write is refused; a licence time is UTC to the minute (`formatUtc`) |
| Stacking | `components/ui/layers.ts` | chrome 30, rail 40, overlay 50, notice 70, progress 80, skip link 90 |

## Colour, text and width (UI Tier D)

Three rules the lint and the tests hold, so a screen cannot quietly drift:

- **Colour is a token.** `text-success`, `bg-warning/10`, `border-error/30`, `text-info`,
  `text-primary` — never `text-emerald-400`. A raw palette utility is one colour in both skins and
  fails WCAG AA in one of them; `eslint.config.js` bans it (and `text-muted-foreground/60`, text at
  a fraction of its token) outside `components/ui`. Fade a decorative icon with `opacity-*`, a
  disabled control with `opacity-50`. `src/lib/tokenContrast.test.ts` reads `index.css` and holds
  every text token on every surface, and every status token on its own tint, at 4.5:1 in both
  skins (the WCAG arithmetic is `src/test/contrast.ts`, shared with the component contrast tests);
  `e2e/demo/d2-contrast.spec.ts` runs axe's `color-contrast` over the real pages, then the WCAG A
  and AA rules over every workspace page and a dataset's tabs, and fails on any `/api` request
  that leaves the demo simulation.
- **Format in one place.** `lib/format.ts` (see the table above). Tests run in `TZ=UTC`
  (`src/test/globalSetup.ts`); pass `timeZone` to a formatter for another zone.
- **Content is selectable, chrome is not.** `select-none` belongs on buttons, the rail and the top
  bar, not on a page's root, a number or a name; a value people paste into a query gets a
  `CopyButton`.

To test a shell mode in jsdom, `stubViewport(width)` from `src/test/viewport.ts` answers
`matchMedia`'s `(min-width: …)` queries and can be resized; `e2e/demo/d1-responsive.spec.ts` measures
the real layout.

## API types

`src/services/types.ts` is hand-written and is the only source for wire shapes.
It mirrors the backend DTOs. No generated `openapi.d.ts` is checked in, because a
committed copy went stale and contradicted the backend without anything noticing.
`npm run generate:api` reads `/v3/api-docs` from a running backend, so use it to
compare, not to produce a file to commit. It needs the standalone stack
(`docker compose -f compose.standalone.yml up` from the repository root): its URL is
port 8080, where that stack serves the API, and only that stack lets an anonymous
request read the document. A development backend on 8081 asks the caller to sign in
instead of returning it, and on the development stack port 8080 is Keycloak.

## More

- [Documentation site](https://dtak-upc.github.io/aran/)
- [Contributing](../CONTRIBUTING.md)
