import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { RequireAuth } from '@/components/RequireAuth';
import { AppLayout } from '@/layouts/AppLayout';
import { ErrorBoundary } from '@/components/ErrorBoundary';
import { LoginView } from '@/views/LoginView';
import { OfflineView } from '@/views/OfflineView';
import { NotFoundView } from '@/views/NotFoundView';
import { ROUTE_CHUNKS, type ChunkPath } from '@/routeChunks';
import { trackRouteLoad } from '@/stores/navigationStore';
import { QueryProvider } from '@/components/QueryProvider';

/**
 * Routed views are code-split: each one becomes its own chunk, fetched the first
 * time its route is visited. Loading all eleven eagerly meant every user paid for
 * the query workbench and the dataset browser — the two heaviest views in the
 * app — before they could see the dashboard.
 *
 * Deliberately NOT split: `RequireAuth`, `AppLayout`/`IconRail` (they wrap every
 * route, so splitting them just adds a round trip to every first paint),
 * `LoginView` (the landing route for an unauthenticated user — splitting it puts
 * a spinner in front of the very first screen anyone sees) and `OfflineView` (it is
 * shown when the backend may be down, and the backend is what serves the chunks: a
 * lazy import would fail there and blank the whole app).
 *
 * `.then(m => ({ default: m[name] }))` because these views export named symbols only;
 * AdminView alone is loaded through its default export.
 */
type ChunkModule<P extends ChunkPath> = Awaited<ReturnType<(typeof ROUTE_CHUNKS)[P]>>;
/** The chunk's exports that are components, so a misspelt view name fails to compile. */
type ViewExport<P extends ChunkPath> = {
  [K in keyof ChunkModule<P>]: ChunkModule<P>[K] extends ComponentType ? K : never;
}[keyof ChunkModule<P>];

// Through ROUTE_CHUNKS (one table the rail prefetches from) and trackRouteLoad (the top bar's
// progress bar shows while a chunk is in flight — UI audit J8-F16).
function routeView<P extends ChunkPath>(path: P, name: ViewExport<P>) {
  return lazy(() =>
    trackRouteLoad(ROUTE_CHUNKS[path]() as Promise<ChunkModule<P>>)
      .then((m) => ({ default: m[name] as ComponentType })),
  );
}

const TenantSelectView = routeView('/tenants', 'TenantSelectView');
const DashboardView = routeView('/dashboard', 'DashboardView');
const ProjectListView = routeView('/projects', 'ProjectListView');
const RepositoriesListView = routeView('/repositories', 'RepositoriesListView');
const DatasetsListView = routeView('/datasets', 'DatasetsListView');
const OqlPlanView = routeView('/oql', 'OqlPlanView');
const AlignmentsView = routeView('/alignments', 'AlignmentsView');
const VersionsView = routeView('/versions', 'VersionsView');
const ActivityView = routeView('/activity', 'ActivityView');
const ProductsView = routeView('/products', 'ProductsView');
const ClassesView = routeView('/classes', 'ClassesView');
// Default export, unlike the views above — and split for a second reason: most
// people never open administration at all.
const AdminView = lazy(() => trackRouteLoad(ROUTE_CHUNKS['/admin']()));

/** Shown only while a route chunk is in flight — matches the app's other loading states. */
const RouteFallback = () => (
  <div className="flex-grow flex flex-col items-center justify-center gap-3 min-h-0 py-16 text-muted-foreground select-none">
    <Loader2 className="animate-spin w-8 h-8 text-primary opacity-50" />
    <span className="font-mono text-xs uppercase tracking-widest">Loading...</span>
  </div>
);

/** A workspace page: signed in, inside the shell, and a crash stays inside the page. */
const workspace = (view: ReactNode) => (
  <RequireAuth>
    <AppLayout><ErrorBoundary>{view}</ErrorBoundary></AppLayout>
  </RequireAuth>
);

function App() {
  return (
    <QueryProvider>
      <BrowserRouter>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            {/* Public routes */}
            <Route path="/login" element={<LoginView />} />
            <Route path="/offline" element={<OfflineView />} />

            {/* Protected routes — each wrapped in RequireAuth + AppLayout + ErrorBoundary */}
            <Route path="/tenants" element={workspace(<TenantSelectView />)} />
            <Route path="/dashboard" element={workspace(<DashboardView />)} />
            <Route path="/projects" element={workspace(<ProjectListView />)} />
            {/* What happened: every member reads their projects' lines, an owner the organization's
                (UI-OD11). The administration area's Activity section is the same feed. */}
            <Route path="/activity" element={workspace(<ActivityView />)} />
            <Route path="/repositories" element={workspace(<RepositoriesListView />)} />
            {/* A repository's own page (UI Tier C1, J2-F14); `?repo=` on the list stays its quick look. */}
            <Route path="/repositories/:repositoryId" element={workspace(<RepositoriesListView />)} />
            <Route path="/datasets" element={workspace(<DatasetsListView />)} />
            {/* The dataset detail is a routed page, not a modal: linkable, refreshable,
                two-tab friendly (redesign brief, datasets HIGH #2). Same component — the
                detail is URL-driven state inside it. */}
            <Route path="/datasets/:datasetId" element={workspace(<DatasetsListView />)} />
            <Route path="/alignments" element={workspace(<AlignmentsView />)} />
            <Route path="/oql" element={workspace(<OqlPlanView />)} />
            <Route path="/versions" element={workspace(<VersionsView />)} />
            <Route path="/products" element={workspace(<ProductsView />)} />
            {/* A product's own page (UI Tier C1): the list's route component renders it, as the
                dataset list renders a dataset's. */}
            <Route path="/products/:productId" element={workspace(<ProductsView />)} />
            {/* The active project's integrated classes, and each one's page (UI Tier C1, J4-F19):
                each project has a schema of its own, like the schema versions they belong to. */}
            <Route path="/classes" element={workspace(<ClassesView />)} />
            <Route path="/classes/:name" element={workspace(<ClassesView />)} />
            {/* Administration — deliberately NOT wrapped in AppLayout. It is a separate
                surface with its own chrome (AdminLayout), not a page in the workspace;
                see the comment on AdminLayout for why.

                Not gated in the router either: the workspace hides the entry for members,
                but /api/tenant/admin/** is OWNER-only server-side and that is the real
                boundary. A route guard here would only decide what a hand-typed URL
                renders. */}
            {/* Users, not Usage: the admin area is opened to do something far more often than to read a number. */}
            <Route path="/admin" element={<Navigate to="/admin/users" replace />} />
            <Route path="/admin/:section" element={
              <RequireAuth>
                <ErrorBoundary><AdminView /></ErrorBoundary>
              </RequireAuth>
            } />


            <Route path="/" element={<Navigate to="/dashboard" replace />} />
            {/* An address that names no page says so inside the shell, rather than landing on Home. */}
            <Route path="*" element={workspace(<NotFoundView />)} />
          </Routes>
        </Suspense>
      </BrowserRouter>
    </QueryProvider>
  );
}

export default App;
