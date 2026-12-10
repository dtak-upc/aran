# Browser end-to-end suite

Drives the real UI in Chromium against a stack this suite starts and stops itself.

## Running

    make e2e                      # from the repo root
    cd aran-web && npm run test:e2e -- a1     # one spec
    cd aran-web && npm run test:e2e -- --headed --workers=1   # watch it

Requires Docker. `make e2e` creates what the stack runs from — the lake venv with freyja's
dependencies, aran-mcp's venv and aran-web's node modules — and installs Chromium; running
`npm run test:e2e` directly needs those in place first (`make bootstrap` creates all but Chromium).

`e2e/demo/` is not part of this suite: it is the demo-mode browser checks, with their own config
(`npx playwright test -c playwright.demo.config.ts`), a `VITE_DEMO` dev server, a stand-in Keycloak
and no Docker — see `aran-web/README.md`. They reuse the page objects in `e2e/pages`.
`./scripts/validate.sh` runs them after the web build and lint, in both modes, when a Playwright
Chromium is installed; without one it prints a `SKIPPED:` line naming what is missing.

## How isolation works

Each project has a schema of its own, but a user belongs to exactly one organisation, and an
organisation's repositories, datasets and projects share one Fuseki dataset. The page objects
also find a project by its name, which is a label two projects of an organisation may share.
Each spec therefore gets its own Keycloak user, and with it its own organisation and its
own Fuseki dataset. That is what lets the specs run in parallel. Each spec user is the owner of
its organisation.

A spec that needs a second person lists its id in `SECOND_PEOPLE` as well. That person is
`e2e-<id>-member`: a member of the same organisation, not an owner, and with no platform role,
because an owner reads every project. `pb1` is the only such spec.

Identities live in one list (`SPEC_IDS` in `e2e/stack/spec-ids.mjs`, 29 spec users, plus one
second person) and are generated into both the e2e Keycloak realm and the matching Flyway seed:

    node docker/e2e/generate-identities.mjs

Editing `SPEC_IDS` or `SECOND_PEOPLE` in `e2e/stack/spec-ids.mjs` means regenerating both the
realm and the seed with that command. Both lists are append only: user and organisation ids are
derived from a spec's position.

## The project boundary

`pb1-project-boundary.spec.ts` tells one story in four serial tests. The spec's owner creates
project A, loads two CSV files, promotes a schema and saves a product. The second person, not a
member of A, does not see A, and A's dataset, product, class and versions show the not-found or
no-project state by address; no answer about A's things succeeds for them. Made a viewer, they
query A, open its product, and find "save as data product", the product's delete and the schema
rebuild disabled with the viewer sentence shown; a change sent anyway gets 403
`PROJECT_ROLE_REQUIRED`. Made an editor, they save a product. Then they create project B with a
class of the same name over other rows: each workbench answers with its own project's rows, and
B's promote leaves A's versions and A's answer as they were.

The default run is 83 tests in 35 files (`npx playwright test --list`). `ARAN_E2E_STRESS=1`
runs the five `@stress` tests in their own file instead.

## Design facts the page objects rely on

- Join discovery runs only when asked, through "Auto-Infer Join Alignments" or the panel's
  own Run. Choosing the two sources does not start a run or open a modal over the
  controls, so `AlignmentsPage` has nothing to dismiss before it acts, and
  `closeDiscovery()` closes only the panel `runDiscovery()` opened. Opening the panel on a pair with no candidates
  starts a run, and Run stays disabled until it ends, so `runDiscovery()` clicks Run only
  when nothing is in flight. The panel closes after an accept only when every
  candidate was added; a refused one keeps it open with its reason on the row.
- A promote is confirmed in a dialog (`promote-confirm`, audit J4-F1). The dialog shows the diff
  against the project's ACTIVE schema and says "this project", and `promote-confirm-confirm` stays
  disabled until the diff has loaded. `AlignmentsPage.promote()` clicks through it and fails
  at once on `promote-confirm-error`. Each project has a schema of its own, so another project's
  promoted classes never refuse a promote, a retry's included.
- Confirmations are in-app (`ConfirmDialog`, J8-F14). Playwright never auto-dismisses one,
  so a spec that deletes something clicks `<testId>-confirm`.

## Ports

Everything is offset from dev so this runs beside `make all`: Vite 5273,
backend 8181, Keycloak 8180, lake 8185, freyja 8186, Fuseki 3130, Postgres
55432 (aran) / 55433 (federated source) / 55434 (lake). The demo-mode checks
use Vite 5287 (`ARAN_DEMO_PORT`) and nothing else.

## Debugging a failure

Stack logs are kept at `build/e2e-run/` whenever a test fails. Playwright
traces are under `aran-web/test-results/`:

    cd aran-web && npx playwright show-trace test-results/<dir>/trace.zip

A health-gate failure names the service that did not come up; read that
service's log first. Never pass `--reporter=line`: it replaces the config's
reporter list and drops the keep-logs reporter that preserves `build/e2e-run/`
after a failure.

## Fixtures

`e2e/data/` holds seven sources whose value domains are built for join
discovery; see the comment on `EXPECTED` in `e2e/data/index.ts`. Editing a
fixture means editing `EXPECTED` in the same commit.

`curated_papers.csv` is the eighth file and stays outside `EXPECTED` on
purpose: it carries no join-discovery signal, and adding it would make every
count there wrong. It exists for denial-constraint discovery (`v34-…`), and that
spec derives its two key facts from the file instead of hard-coding them; see
the block above `EXPECTED`.

`t1-walkthrough.spec.ts` is the exception to all of the above. It uploads
the files in `demo/seminar/`, not `e2e/data/`, because it performs the docs
walkthrough (`docs-site/docs/start-here/walkthrough.md`). It reads the
page's own queries, alignment tables and constraints through
`e2e/data/walkthrough.ts`, and derives its expected rows from the seminar
files. Editing the page or a seminar file therefore changes that spec's
input. When they drift apart, the spec says which one it disagrees with.

`venues.parquet` is committed as a binary; regenerate with:

    aran-lake/.venv/bin/python aran-web/e2e/data/generate-parquet.py

## More

The [documentation site](https://dtak-upc.github.io/aran/) describes the platform under
test. [CONTRIBUTING.md](../../CONTRIBUTING.md) covers the wider validation gate.
