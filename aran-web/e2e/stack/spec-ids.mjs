/**
 * The single canonical list of Playwright spec ids and the shared Keycloak
 * password for their e2e users. Plain ESM (no TypeScript loader) so that
 * both `docker/e2e/generate-identities.mjs` — run with plain `node`, no
 * npm dependencies — and `specUsers.ts` import the same values instead of
 * hand-carrying separate copies.
 *
 * Types live in the companion `spec-ids.d.mts`, which pins `SPEC_IDS` to a
 * readonly tuple of these exact string literals so `SpecId` in
 * `specUsers.ts` stays a real union instead of degrading to `string`.
 */
export const SPEC_IDS = Object.freeze([
  'auth',
  'a1', 'a2', 'a3', 'a4', 'a5',
  'b1', 'b2', 'b3', 'b4', 'b5',
  'c1', 'c2', 'c3',
  // Schema drift (see specs/d1-schema-drift.spec.ts). Renames a dataset, which
  // re-mints every IRI in its source graph — so it needs its own tenant like
  // every other scenario.
  'd1',
  // Stress/performance (see specs/s1-query-stress.spec.ts). Tagged @stress and
  // excluded from the default run, but it still needs its own tenant.
  's1',
  // APPEND ONLY, even when a new id belongs alphabetically elsewhere. Tenant and
  // user UUIDs are derived from POSITION in this array, and the derived rows are
  // baked into db/seed-e2e/V4__seed_e2e_data.sql — a checked-in Flyway migration.
  // Inserting in the middle renumbers every id after it and changes that
  // migration's checksum, which Flyway refuses on any database that already
  // applied it. Grouping is cosmetic; stable ids are not.
  //
  // a6 — refresh policy (specs/a6-refresh.spec.ts). Re-imports a table.
  'a6',
  // p1 — programmatic clients, live (specs/p1-mcp-live-client.spec.ts). Materializes a
  // data product and drives aran-mcp with a real MCP client, so it needs its own tenant
  // like every other scenario.
  'p1',
  // v32 / v34: the wrapper-expansion and constraint-discovery loops
  // (specs/v32-wrapper-expansion.spec.ts, specs/v34-constraint-discovery.spec.ts). Each
  // promotes its own schema, so each needs its own tenant.
  'v32',
  'v34',
  // v37 — virtual data products, the browser half (specs/v37-virtual-products.spec.ts).
  // Promotes its own schema and enforces a denial constraint on it, so it needs its own
  // tenant like every other scenario.
  'v37',
  // ui1 — the soft-skin UI contract (specs/ui1-soft-ui.spec.ts): routed dataset
  // deep links, the command palette, breadcrumbs, the stepper, the accessible
  // dialog, light-by-default. Registers one dataset, so it needs its own tenant.
  'ui1',
  // t1 — the docs walkthrough performed as written (specs/t1-walkthrough.spec.ts). Promotes
  // its own schema, so it needs its own tenant like every other scenario.
  't1',
  // q1–q4 — the query-first worksheet (UI Tier B1b, audit §4.5): q1 the result bound to the run
  // that produced it (R3), q2 errors and the no-schema guide, q3 Sources read over a federated
  // Postgres table with an Every refresh policy, q4 the SQL tier's own buffer. Each promotes its
  // own schema (q2 first queries before any promote), so each needs its own tenant.
  'q1',
  'q2',
  'q3',
  'q4',
  // q5 — saved worksheets (UI Tier B3, audit §4.3 S9, W-B9): save to a project, reload, open from
  // the list, and a save from a second browser answered with "Save mine as a copy". It creates its
  // own project and needs no promote, but saves to the store, so it needs its own tenant.
  'q5',
  // pb1 — the project boundary inside one organisation (specs/pb1-project-boundary.spec.ts):
  // projects, their members and roles, and two projects' schemas side by side. It promotes in two
  // projects, so it needs its own tenant like every other scenario.
  'pb1',
]);

/**
 * Specs that need a second person in their organisation: a MEMBER, not an owner, because an owner
 * reads every project and so could never be shown a project's boundary. Each is a spec id above;
 * its person is `e2e-<id>-member`, in that spec's tenant. Append only, for the same reason as
 * SPEC_IDS: the user id is derived from the spec's position there.
 */
export const SECOND_PEOPLE = Object.freeze([
  'pb1',
]);

export const SPEC_PASSWORD = 'e2e';
