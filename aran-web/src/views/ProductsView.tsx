import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api } from '@/services/api';
import { errorMessage } from '@/lib/errors';
import { CmdHeader } from '@/components/CmdHeader';
import { JobCard } from '@/components/JobCard';
import { useProjectsStore } from '@/stores/projectsStore';
import { useAuthStore } from '@/stores/authStore';
import { useJobsStore } from '@/stores/jobsStore';
import { useJobsSettled } from '@/hooks/useJobEvents';
import { useProjectProducts, useSchemaVersions } from '@/hooks/queries';
import { isFailure, isProductJob, jobForCard, latestJob, materializeBusy, resolveProductStatus } from '@/lib/jobs';
import { UseWithAgentsDialog } from '@/components/UseWithAgentsDialog';
import { agentUnreadableReason } from '@/lib/agentSidecar';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { accessModeOf, ACCESS_MODE_COPY, productFailureCopy } from '@/lib/productAccessMode';
import { cubesEnabledFrom } from '@/lib/features';
import { CONCEPTS } from '@/lib/concepts';
import { openButtonTestId, versionLabel as schemaVersionLabel } from '@/lib/productDoors';
import { AccessBadge, StatusBadge } from '@/components/products/ProductBadges';
import { CubesSection } from '@/components/products/CubesSection';
import { ProductPage } from '@/views/ProductPage';
import type { DataProduct, DataProductStatus, Job, SchemaVersion } from '@/services/types';
import { formatCount } from '@/lib/format';
import { productPath } from '@/lib/objectPaths';
import { without } from '@/lib/records';
import { Time } from '@/components/ui/Time';
import { Table, type TableColumn } from '@/components/ui/Table';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { PRODUCTS_READ_ONLY_NOTE, projectChoiceLabel, readOnlyProps } from '@/lib/projectAccess';
import { ReadOnlyNote } from '@/components/ReadOnlyNote';
import { Toast } from '@/components/ui/Toast';
import { useToast } from '@/hooks/useToast';

/**
 * ProductsView (M8).
 *
 * A project's data products: named OQL views defined against a schema version,
 * either materialized to parquet snapshots in the lake or VIRTUAL (recomputed on
 * read). The list shows real freshness state (READY / STALE / FAILED — never
 * decorative); Refresh re-materializes as a job whose stages render live in a
 * JobCard. A product opens on its own page (`ProductPage`, UI Tier C1).
 */

/**
 * What the list shows when it has no rows — which is two different facts (J6-F22): a load that
 * failed (say so, offer Retry; never "No data products yet", which reads as "create one" and
 * invites a duplicate) or a project with none (say where products are made, and link there).
 * Presentational, like ProductsTable, so it renders in tests without the view's network effects.
 */
export const ProductsEmptyState: React.FC<{ error: string | null; onRetry: () => void; readOnly?: boolean }> = ({ error, onRetry, readOnly = false }) =>
  error ? (
    <div className="p-4">
      <ErrorBanner
        title="Couldn’t load data products"
        testId="products-load-error"
        onRetry={onRetry}
        retryTestId="products-retry"
      >
        {error}
      </ErrorBanner>
    </div>
  ) : (
    <div className="p-4 text-[11px] font-mono text-muted-foreground flex flex-col items-start gap-2">
      <span>
        {readOnly
          // A viewer cannot save one, so "save as data product" pointed at a gesture they do not have.
          ? 'No data products yet. An editor of this project saves one from the workbench; you can still query the schema there.'
          : 'No data products yet. A product is a query you save from the workbench (“save as data product” under its result).'}
      </span>
      <Link
        to="/oql"
        className="text-[11px] px-2 py-1 border border-border rounded text-foreground hover:border-primary hover:text-primary"
      >
        Open the workbench
      </Link>
    </div>
  );


/** One product of the list, with what the page knows of its materialize job. */
export interface ProductListItem {
  product: DataProduct;
  versionLabel: string;
  /**
   * The product's latest materialize job, when the page should show it: a live one, or a failure
   * nobody has dismissed. Found in the jobs store by product id, so it survives a navigation and
   * a reload (UI audit J6-F7) — and it covers a cube's star-table jobs, which no page started.
   */
  job?: Job | null;
  /**
   * Refresh must wait (`materializeBusy`): a run is live, starting, or the row says
   * MATERIALIZING and the page does not yet know that run ended. Defaults to "a job is live".
   */
  busy?: boolean;
}

interface ProductsTableProps {
  items: ProductListItem[];
  onOpenDetail: (product: DataProduct) => void;
  onUseWithAgents: (product: DataProduct) => void;
  onMaterialize: (product: DataProduct) => void;
  /** Why the caller may not refresh (a viewer's sentence) and the note that says it; null when they may. */
  readOnlyReason?: string | null;
  /** The card's own terminal callback. The page re-reads products through `useJobsSettled`. */
  onJobDone?: () => void;
  /** Dismiss the product's failed job card; the jobs drawer keeps it. */
  onJobDismiss?: (product: DataProduct) => void;
  /** A retry from a failed job's card started this job. */
  onJobRetried?: (jobId: string) => void;
}

/** A listed product with the status its job resolves it to. */
interface ProductListRow extends ProductListItem {
  job: Job | null;
  virtual: boolean;
  status: DataProductStatus;
  /** A materialization of it is running. */
  live: boolean;
  /** Why it failed, said under its row when no job card says it. */
  lastError: string | null;
  refreshBlocked: boolean;
}

function listRow({ product: p, versionLabel, job = null, busy }: ProductListItem): ProductListRow {
  // Register F5 for products: MATERIALIZING is only true while a job is live. A failed job makes
  // the row FAILED with its reason, and with no live job nothing may keep refresh disabled.
  const resolved = resolveProductStatus(p.status, job);
  const failedJob = !!job && isFailure(job);
  return {
    product: p,
    versionLabel,
    job,
    virtual: accessModeOf(p) === 'VIRTUAL',
    status: resolved.status as DataProductStatus,
    live: resolved.live,
    lastError: resolved.status === 'FAILED' && !failedJob ? (p.lastError ?? resolved.reason) : null,
    refreshBlocked: busy ?? resolved.live,
  };
}

const COLUMNS: TableColumn<ProductListRow>[] = [
  // Pinned so that, on a phone, nothing is: a table that pins a name pins its actions only from
  // 768 px, and the actions pinned at 390 px would cover the age under the name (J6-F23).
  { key: 'name', label: 'name', sortValue: (r) => r.product.name, sticky: 'left' },
  // Access and lifecycle are two different facts — one says how reads work, the other whether the
  // data needs attention — so they get two columns rather than two unexplained chips crammed into
  // one (redesign brief, products MED).
  { key: 'status', label: 'status' },
  { key: 'access', label: 'access' },
  {
    key: 'definedOn',
    label: 'defined on',
    title: 'The schema version the product was defined against — provenance, not a pin: a refresh or a virtual read runs under the active one',
  },
  { key: 'rows', label: 'rows', align: 'right', num: true, sortValue: (r) => r.product.rowCount },
  // A VIRTUAL product has no copy to date: it sorts after every dated one, whichever way.
  { key: 'asOf', label: 'data as of', sortValue: (r) => r.product.materializedAt },
  { key: 'actions', label: '', srLabel: 'actions', align: 'right', sticky: 'right' },
];

/** The products table: each product's row, and under it its job card while a materialization runs
 *  or failed, or the failure no card says. Presentational only (no state but its sort) so it can be
 *  rendered directly in tests — `ProductsView` itself fetches over the network, which
 *  `renderToStaticMarkup` cannot wait on. */
export const ProductsTable: React.FC<ProductsTableProps> = ({
  items, onOpenDetail, onUseWithAgents, onMaterialize, onJobDone, onJobDismiss, onJobRetried, readOnlyReason = null,
}) => (
  <Table
    id="tour-products-list"
    caption="The project’s data products"
    className="min-w-[44rem] font-mono"
    columns={COLUMNS}
    rows={items.map(listRow)}
    rowKey={(r) => r.product.id}
    // Name-keyed so a spec can assert on ONE product's row — the access badge and the refresh
    // button are per-row, and the claim `v37-virtual-products.spec.ts` makes is that a VIRTUAL row
    // has the badge and NOT the button while a MATERIALIZED row next to it has both. An unscoped
    // `product-access-badge` read cannot express that.
    getRowTestId={(r) => `product-row-${r.product.name}`}
    onRowClick={(r) => onOpenDetail(r.product)}
    renderCell={{
      name: ({ product: p, virtual }) => (
        <>
          {/* The name is the keyboard way in (J6-F8): a link to the product's own page (C1), so it
              opens in a new tab with Ctrl/⌘-click too; the row's click is a mouse convenience. */}
          <Link
            to={productPath(p.id)}
            data-row-primary
            // From 1024 px the pinned name is bounded at 22 rem: a longer one is cut there, whole on hover.
            title={p.name}
            className="text-left text-foreground hover:underline underline-offset-2 focus-visible:underline"
            data-testid={openButtonTestId(p.name)}
          >
            {p.name}
          </Link>
          {/* What a phone user checking last night's refresh came for (J6-F23): the age sits under
              the name, so it is on screen without scrolling the table sideways. Wide screens have
              the column. */}
          <span aria-hidden="true" className="block md:hidden mt-0.5 text-[11px] text-muted-foreground">
            {virtual ? ACCESS_MODE_COPY.VIRTUAL.rowFreshness : p.materializedAt ? <>data as of <Time at={p.materializedAt} /></> : 'never refreshed'}
          </span>
        </>
      ),
      status: (r) => <StatusBadge status={r.status} />,
      access: (r) => <AccessBadge mode={accessModeOf(r.product)} />,
      definedOn: (r) => (
        <span className="text-muted-foreground" title={r.product.schemaVersionId}>schema {r.versionLabel}</span>
      ),
      rows: (r) => (r.product.rowCount !== null ? formatCount(r.product.rowCount) : '—'),
      asOf: ({ product: p, virtual }) => (
        <span className="text-muted-foreground">
          {virtual ? (
            // VIRTUAL never materializes, so "never" (the MATERIALIZED not-yet-refreshed
            // case) would read as broken rather than as the mode it actually is.
            <span className="text-primary">{ACCESS_MODE_COPY.VIRTUAL.rowFreshness}</span>
          ) : (
            p.materializedAt ? <Time at={p.materializedAt} /> : 'never'
          )}
        </span>
      ),
      actions: ({ product: p, virtual, live, refreshBlocked }) => (
        <>
          <button
            className="text-[10px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary disabled:opacity-50 disabled:cursor-not-allowed"
            onClick={() => onUseWithAgents(p)}
            data-testid={`use-with-agents-${p.name}`}
            // Disabled with its reason, never hidden: the dialog behind it only said the same.
            disabled={agentUnreadableReason(p) !== null}
            aria-describedby={agentUnreadableReason(p) === null ? undefined : `agents-unbuilt-${p.id}`}
            title={agentUnreadableReason(p)
              ?? 'Read this product from Claude Desktop, Claude Code or another MCP client'}
          >
            ⌁ agents
          </button>
          {agentUnreadableReason(p) !== null && <span id={`agents-unbuilt-${p.id}`} className="sr-only">{agentUnreadableReason(p)}</span>}
          {!virtual && (
            <button
              className="ml-2 text-[10px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary disabled:opacity-50 disabled:cursor-not-allowed"
              disabled={refreshBlocked}
              onClick={() => void onMaterialize(p)}
              data-testid={`materialize-${p.name}`}
              title={live
                ? 'A materialization of this product is running'
                : refreshBlocked
                  ? 'This product is materializing — waiting for its job to say it has finished (see Jobs)'
                  : p.snapshotId ? 'Re-materialize from the current schema' : 'Build its first snapshot from the current schema'}
              {...readOnlyProps(readOnlyReason, PRODUCTS_READ_ONLY_NOTE)}
            >
              {/* Nothing to refresh before a first build: "refresh" read as if rows existed. */}
              {p.snapshotId ? '⟳ refresh' : '⟳ build'}
            </button>
          )}
        </>
      ),
    }}
    renderDetail={({ product: p, job, lastError }) => (job || lastError) ? (
      <div className="space-y-2">
        {job && (
          <JobCard
            jobId={job.id}
            title={`materialize ${p.name}`}
            onDone={onJobDone}
            onDismiss={onJobDismiss && (() => onJobDismiss(p))}
            onRetried={onJobRetried}
            retryReadOnly={readOnlyProps(readOnlyReason, PRODUCTS_READ_ONLY_NOTE)}
          />
        )}
        {lastError && (
          // The failure, under the row, even with no job card — a product that failed yesterday
          // still says why (J6-F7) — worded by mode: a VIRTUAL product is never materialized, it
          // fails when a promote leaves its query unresolved (review of C1).
          <div className="text-[11px] text-error" data-testid={`product-error-${p.name}`}>
            <span className="font-semibold">{productFailureCopy(p).lead}</span>
            <span className="select-text">{lastError}</span>
          </div>
        )}
      </div>
    ) : null}
  />
);

interface ProductsViewProps {
  /**
   * Overrides the deployment capability. Only tests pass it: the app reads `features.cubes`
   * from the `/api/me` payload the auth store already holds (this view renders behind
   * `RequireAuth`, so that payload has arrived). The seam exists because a zustand hook reads
   * the store's INITIAL state under `renderToStaticMarkup`, which is how every component test
   * in this project renders.
   */
  cubesEnabled?: boolean;
}

/** Stable empties: an effect keyed on the list must not re-run every render while nothing is read. */
const NO_PRODUCTS: DataProduct[] = [];
const NO_VERSIONS: SchemaVersion[] = [];

/**
 * `/products` lists the active project's products; `/products/:productId` is one product's own page
 * (UI Tier C1, `ProductPage`). One route component for both, as the dataset list and page are.
 */
export const ProductsView: React.FC<ProductsViewProps> = (props) => {
  const { productId } = useParams<{ productId: string }>();
  // Keyed by id: /products/A → /products/B (a palette pick, back/forward) reuses this route
  // element, and the page's state — a preview read, a download or action error — is product A's.
  // Without the key a VIRTUAL B showed A's preview and saved it as B's CSV (review 2 of C1).
  return productId ? <ProductPage key={productId} productId={productId} /> : <ProductsList {...props} />;
};

const ProductsList: React.FC<ProductsViewProps> = ({ cubesEnabled: cubesEnabledOverride }) => {
  const navigate = useNavigate();
  const location = useLocation();
  // Selected field by field: `load()` fires several separate `set()` calls, and a
  // whole-store subscription re-renders this whole view on each one.
  const projects = useProjectsStore((s) => s.projects);
  const loadProjects = useProjectsStore((s) => s.load);
  // Global, not per-visit: arriving from the workbench right after saving a product
  // used to land on an empty "select a project" gate every time (redesign brief).
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);
  const projectId = activeProjectId ?? '';
  const { readOnlyReason } = useProjectPermissions(projectId);
  const setProjectId = (id: string) => setActiveProject(id || null);
  // The project's products and the tenant's versions are server state in the query cache (UI
  // Tier C7): a return visit, or a switch back to a project already read, paints the last answer
  // and re-reads it underneath (J8-F18); a product created, deleted or materialized anywhere
  // re-reads it (lib/cacheInvalidation.ts). Only a project's first read is "loading" — a re-read
  // keeps the table on screen instead of blanking it to "loading…" after every job.
  const productsQuery = useProjectProducts(projectId);
  const products = productsQuery.data ?? NO_PRODUCTS;
  const versions = useSchemaVersions(projectId || null).data ?? NO_VERSIONS;
  const loading = !!projectId && productsQuery.isPending;
  // What an action here could not do (start a materialization), beside why the list could not be
  // read; a successful re-read clears the former, as the old single re-read did.
  const [actionError, setError] = useState<string | null>(null);
  const loadError = productsQuery.error != null && !productsQuery.isFetching
    ? errorMessage(productsQuery.error, 'Failed to load data products.')
    : null;
  const error = actionError ?? loadError;

  // Materialize jobs come from the jobs store, found by product id — not from page state, which
  // forgot a running refresh on navigation and dropped a failed card the moment it arrived (J6-F7).
  const storeJobs = useJobsStore(s => s.jobs);
  const dismissedJobs = useJobsStore(s => s.dismissed);
  const jobsLoaded = useJobsStore(s => s.loadedAt !== null);
  const latestFor = (p: DataProduct) => latestJob(Object.values(storeJobs), j => isProductJob(j, p.id));
  const jobFor = (p: DataProduct) => jobForCard(latestFor(p), dismissedJobs);
  // Products whose materialize was requested and whose job this page cannot see yet — the gap
  // between the click and the job reaching the store, in which a second click would start a
  // second run.
  const [starting, setStarting] = useState<Record<string, true>>({});
  const [searchParams] = useSearchParams();
  const linkedProductId = searchParams.get('product');

  // The MCP connect panel. Keyed off a product rather than a boolean so the dialog
  // always has one to name, and closes by being set back to null.
  const [agentsFor, setAgentsFor] = useState<DataProduct | null>(null);

  // Cubes: the OLAP shaping layer over the same integrated classes these products are
  // made of, so it belongs on this page rather than in a section of its own — see CubesSection,
  // which owns all of it including the only call to api.listCubes.
  //
  // Whether it is here at all is the DEPLOYMENT's answer, not this bundle's: one build serves
  // every deployment, so `GET /api/me` publishes `features.cubes` (from `aran.cubes.enabled`,
  // off by default). With it off the cube routes answer 404 — CubeController is not even a
  // bean — so a wizard button and a panel here could produce nothing but errors.
  const publishedCubes = useAuthStore(s => cubesEnabledFrom(s.me));
  const cubesEnabled = cubesEnabledOverride ?? publishedCubes;
  const [shapeOpen, setShapeOpen] = useState(false);

  useEffect(() => {
    // Read live rather than off the render snapshot: this runs once on mount
    // (`loadProjects` is a stable zustand action) and must see the current list.
    if (useProjectsStore.getState().projects.length === 0) void loadProjects();
  }, [loadProjects]);

  const versionNumberById = useMemo(() => {
    const m: Record<string, number> = {};
    versions.forEach(v => { m[v.id] = v.versionNumber; });
    return m;
  }, [versions]);

  /** Re-read the list now — joining a re-read already in flight rather than starting a second. */
  const refresh = () => {
    if (!projectId) return;
    void productsQuery.refetch({ cancelRefetch: false });
  };

  const freshProducts = productsQuery.data;
  useEffect(() => {
    if (!freshProducts) return;
    // A successful re-read clears what an earlier action could not do.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (productsQuery.isSuccess) setError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [freshProducts]);

  // A materialize that ends — started here, from a cube, or before a navigation — re-reads the
  // products, so the row's status, rows and "data as of" catch up without a reload.
  useJobsSettled(products.map(latestFor), () => refresh());

  useEffect(() => {
    // Another project's failure does not belong to this one's list.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setError(null);
  }, [projectId]);

  async function materialize(product: DataProduct) {
    // Never offered for a VIRTUAL product (ProductsTable hides the button, and the backend
    // rejects the call outright) — this guard is only for a stale reference reaching here
    // some other way; it costs nothing to keep it honest too.
    if (accessModeOf(product) === 'VIRTUAL') return;
    setStarting(prev => ({ ...prev, [product.id]: true }));
    try {
      const { jobId } = await api.materializeProduct(projectId, product.id);
      // The row re-reads when this job ends through useJobsSettled above, which hears a job this
      // tab started even when it first sees it finished. Awaited so the button stays disabled
      // until the job is in the store and holds it disabled itself.
      await useJobsStore.getState().started(jobId);
    } catch (e: unknown) {
      setError(errorMessage(e, 'Failed to start materialization.'));
    } finally {
      setStarting(prev => without(prev, product.id));
    }
  }

  /** A product opens on its own page (UI Tier C1, J6-F8) — linkable, and never below the fold. */
  const openProduct = (product: DataProduct) => navigate(productPath(product.id));

  // `/products?product=<id>` — where "open data products" lands after a save (J6-F5) and older
  // links point: the product's own page now, replacing the address so Back skips the hop.
  useEffect(() => {
    if (linkedProductId) navigate(productPath(linkedProductId), { replace: true });
  }, [linkedProductId, navigate]);

  // Back from a product's page, focus lands on its row's link (or, after a delete, the next row's)
  // rather than on the page body: the keyboard user is where they left (J6-F8).
  const returnFocus = (location.state as { focusProduct?: string; focusProductAfterDelete?: string; deletedProductName?: string } | null) ?? null;
  // A delete returns here; the list without the row looked as if nothing had happened.
  const { toast, show: showToast, dismiss: dismissToast } = useToast();
  const deletedName = returnFocus?.deletedProductName;
  useEffect(() => {
    if (!deletedName) return;
    showToast(`Deleted ${deletedName}.`);
    // The browser keeps history state across a reload and Back; left in, the notice came back
    // each time this entry was shown, as if a second delete had happened.
    const { deletedProductName: _shown, ...rest } = returnFocus ?? {};
    navigate(location.pathname + location.search, { replace: true, state: rest });
    // Once per notice: the location it replaces is the one that carried it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deletedName, showToast]);
  const focusDone = useRef(false);
  useEffect(() => {
    if (focusDone.current || !returnFocus || loading) return;
    const deletedId = returnFocus.focusProductAfterDelete;
    const name = deletedId
      ? null
      : products.find(p => p.id === returnFocus.focusProduct)?.name ?? null;
    const target = name ?? (deletedId ? products[0]?.name ?? null : null);
    if (!target) return;
    focusDone.current = true;
    document.querySelector<HTMLElement>(`[data-testid="${openButtonTestId(target)}"]`)?.focus();
  }, [returnFocus, products, loading]);

  return (
    <div className="flex flex-col gap-4 p-4 max-w-6xl mx-auto w-full">
      <div className="bg-card border border-border rounded overflow-hidden">
        <CmdHeader
          command="Data products"
          info={CONCEPTS.dataProduct}
          right={
            <>
              <select
                id="tour-products-project"
                aria-label="Project"
                className="bg-muted border border-border rounded px-2 py-1 text-[11px] font-mono text-foreground"
                value={projectId}
                onChange={e => setProjectId(e.target.value)}
              >
                <option value="">— select a project —</option>
                {projects.map(p => (
                  <option key={p.id} value={p.id}>{projectChoiceLabel(p, projects)}</option>
                ))}
              </select>
              {/* A count only from a read that answered: never "0 products" while loading or beside a failure. */}
              <span data-testid="products-count">
                {productsQuery.data !== undefined ? `${products.length} product${products.length === 1 ? '' : 's'}` : '— products'}
              </span>
              {cubesEnabled && (
                <button
                  className="text-[10px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary disabled:opacity-40 disabled:cursor-not-allowed"
                  data-testid="shape-as-cube-open"
                  disabled={!projectId}
                  {...readOnlyProps(readOnlyReason, PRODUCTS_READ_ONLY_NOTE)}
                  onClick={() => setShapeOpen(true)}
                  title="Shape an integrated class into a star — fact, measures, dimensions, hierarchies"
                >
                  ▦ shape as cube
                </button>
              )}
            </>
          }
        />
        {/* An error over a populated list (a failed refresh or delete) sits above it; over an
            empty one, ProductsEmptyState carries it with its Retry, so a failure never reads as
            "none yet" — nor as nothing at all, which a failed first read used to render. */}
        <ReadOnlyNote id={PRODUCTS_READ_ONLY_NOTE} reason={readOnlyReason} className="m-4" />
        {error && products.length > 0 && (
          <ErrorBanner className="m-4">{error}</ErrorBanner>
        )}
        {!projectId ? (
          <div className="p-4 text-[11px] font-mono text-muted-foreground">
            Select a project to list its data products.
          </div>
        ) : loading ? (
          <div className="p-4 text-[11px] font-mono text-muted-foreground">loading…</div>
        ) : products.length === 0 ? (
          <ProductsEmptyState error={error} onRetry={() => refresh()} readOnly={!!readOnlyReason} />
        ) : (
          <ProductsTable
            items={products.map(p => ({
              product: p,
              versionLabel: schemaVersionLabel(p.schemaVersionId, versionNumberById),
              job: jobFor(p),
              busy: !!starting[p.id] || materializeBusy(p.status, latestFor(p), jobsLoaded),
            }))}
            onOpenDetail={openProduct}
            onUseWithAgents={setAgentsFor}
            onMaterialize={materialize}
            readOnlyReason={readOnlyReason}
            // A failed job keeps its card until dismissed or retried; a finished one
            // re-reads the products (useJobsSettled above).
            onJobDismiss={(p) => {
              const shown = jobFor(p);
              if (shown) useJobsStore.getState().dismiss(shown.id);
            }}
            onJobRetried={() => refresh()}
          />
        )}
      </div>

      {cubesEnabled && (
        <CubesSection
          projectId={projectId}
          products={products}
          shapeOpen={shapeOpen}
          onShapeClose={() => setShapeOpen(false)}
          onProductsChanged={() => refresh()}
        />
      )}

      <Toast toast={toast} onDismiss={dismissToast} testId="products-toast" />

      {agentsFor && (
        <UseWithAgentsDialog
          product={agentsFor}
          projectId={projectId}
          projectHandle={projects.find((p) => p.id === projectId)?.handle}
          onClose={() => setAgentsFor(null)}
        />
      )}
    </div>
  );
};
