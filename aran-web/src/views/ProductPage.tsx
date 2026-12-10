import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Boxes, Loader2, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '@/services/api';
import { errorMessage, isCancelled } from '@/lib/errors';
import { ObjectPage, type ObjectTab } from '@/components/objectPage/ObjectPage';
import { useObjectTab } from '@/hooks/useObjectTab';
import { JobCard } from '@/components/JobCard';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { UseWithAgentsDialog } from '@/components/UseWithAgentsDialog';
import { ApiTokensDialog } from '@/components/ApiTokensDialog';
import { AccessBadge, StatusBadge } from '@/components/products/ProductBadges';
import {
  PREVIEW_ROWS, ProductAccess, ProductHistory, ProductOverview, ProductPreview, ProductSchema, ProductUsedBy,
} from '@/components/products/ProductSections';
import { useProductById, useProductSources, useProductUsage, useSchemaVersions } from '@/hooks/queries';
import { useProjectsStore } from '@/stores/projectsStore';
import { useAuthStore } from '@/stores/authStore';
import { cubesEnabledFrom } from '@/lib/features';
import { useJobsStore } from '@/stores/jobsStore';
import { useJobsRead } from '@/hooks/useJobsRead';
import { usePageObject } from '@/stores/navigationStore';
import { isProductJob, jobForCard, latestJob, materializeBusy, resolveProductStatus } from '@/lib/jobs';
import { accessModeOf } from '@/lib/productAccessMode';
import {
  connectionDetails, cubeMemberDeleteNote, previewsOnOpen, productDeleteRequest, readable, tableNameOf,
} from '@/lib/productDoors';
import { suggestBackendUrl } from '@/lib/mcpConfig';
import type { TransferProgress } from '@/lib/transfer';
import type { DataProduct, DataProductStatus, QueryRunResult, SchemaVersion } from '@/services/types';
import { useProjectPermissions } from '@/hooks/useProjectPermissions';
import { readOnlyProps } from '@/lib/projectAccess';
import { ReadOnlyNote } from '@/components/ReadOnlyNote';

/**
 * A data product's own page (`/products/:productId`, UI Tier C1) on the object-page anatomy:
 * Overview — what it is, what it reads and how fresh each source is (J6-F2), why it is STALE
 * (J6-F12); Schema — its columns (J6-F9); Preview — its rows, live only when asked (J6-F19);
 * Used by — who reads it and how (J6-F9); Access — every door to it (J6-F4); History — its builds.
 *
 * It replaces the detail panel that opened below a long list, out of view and out of reach of a
 * keyboard (J6-F8): the page is linkable, its tab is in the address, and the list is one link back.
 * Exemplar: Databricks' materialized-view page and Snowflake's dynamic-table page (definition,
 * freshness, preview, lineage and consumers in one place).
 */

const TABS = [
  { id: 'overview', label: 'Overview', testId: 'product-tab-overview' },
  { id: 'schema', label: 'Schema', testId: 'product-tab-schema' },
  { id: 'preview', label: 'Preview', testId: 'product-tab-preview' },
  { id: 'used-by', label: 'Used by', testId: 'product-tab-used-by' },
  { id: 'access', label: 'Access', testId: 'product-tab-access' },
  { id: 'history', label: 'History', testId: 'product-tab-history' },
] as const;
type ProductTab = (typeof TABS)[number]['id'];
const TAB_IDS: readonly ProductTab[] = TABS.map((t) => t.id);

const NO_VERSIONS: SchemaVersion[] = [];

export const ProductPage: React.FC<{ productId: string }> = ({ productId }) => {
  const navigate = useNavigate();
  const lookup = useProductById(productId);
  const product = lookup.product;
  usePageObject(product?.name);
  const { readOnlyReason } = useProjectPermissions(product?.projectId);
  const readOnly = readOnlyProps(readOnlyReason, 'product-read-only');

  // The crumb names the product's project, and the list one link back is that project's.
  const activeProjectId = useProjectsStore((s) => s.activeProjectId);
  const projectHandle = useProjectsStore((s) => s.projects.find((p) => p.id === product?.projectId)?.handle);
  const setActiveProject = useProjectsStore((s) => s.setActiveProject);
  const cubesEnabled = useAuthStore((s) => cubesEnabledFrom(s.me));
  useEffect(() => {
    if (product && product.projectId !== activeProjectId) setActiveProject(product.projectId);
  }, [product, activeProjectId, setActiveProject]);

  const [tab, setTab] = useObjectTab(TAB_IDS);
  const versions = useSchemaVersions(product?.projectId ?? null).data ?? NO_VERSIONS;
  const versionNumberById = useMemo(() => {
    const m: Record<string, number> = {};
    versions.forEach((v) => { m[v.id] = v.versionNumber; });
    return m;
  }, [versions]);

  const projectId = product?.projectId ?? null;
  const sourcesQuery = useProductSources(projectId, productId, tab === 'overview');
  const usageQuery = useProductUsage(projectId, productId, tab === 'used-by');

  // Builds and the live job, from the jobs the tab knows (GET /api/jobs + what it started).
  const storeJobs = useJobsStore((s) => s.jobs);
  const dismissed = useJobsStore((s) => s.dismissed);
  const jobsRead = useJobsRead();
  const builds = useMemo(
    () => Object.values(storeJobs).filter((j) => isProductJob(j, productId))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)),
    [storeJobs, productId],
  );
  const latest = latestJob(builds, () => true);
  const shownJob = jobForCard(latest, dismissed);

  // Preview: the stored snapshot loads when the tab opens; a VIRTUAL product only when asked (J6-F19).
  const [preview, setPreview] = useState<QueryRunResult | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const previewToken = useRef<string | null>(null);
  const loadPreview = (p: DataProduct) => {
    const token = `${p.id}:${Date.now()}`;
    previewToken.current = token;
    setPreview(null);
    setPreviewError(null);
    setPreviewLoading(true);
    api.previewProduct(p.projectId, p.id, PREVIEW_ROWS)
      .then((r) => { if (previewToken.current === token) setPreview(r); })
      .catch((e: unknown) => { if (previewToken.current === token) setPreviewError(errorMessage(e, 'Preview failed.')); })
      .finally(() => { if (previewToken.current === token) setPreviewLoading(false); });
  };
  const autoPreviewed = useRef<string | null>(null);
  useEffect(() => {
    if (tab !== 'preview' || !product || !previewsOnOpen(product)) return;
    const key = `${product.id}:${product.snapshotId}`;
    if (autoPreviewed.current === key) return;
    autoPreviewed.current = key;
    // The stored snapshot's first rows, read when the Preview tab opens — no render-time equivalent.
    loadPreview(product);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab, product?.id, product?.snapshotId]);

  const [downloading, setDownloading] = useState(false);
  /** The failed download itself, not a sentence: the error block shows its correlation id (Tier D merge review). */
  const [downloadError, setDownloadError] = useState<unknown>(null);
  const [downloadNote, setDownloadNote] = useState<string | null>(null);
  const [downloadProgress, setDownloadProgress] = useState<TransferProgress | null>(null);
  /** The wait on the download in flight: aborting it ends the wait, never the work on the server (D7). */
  const downloadAbort = useRef<AbortController | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [agentsOpen, setAgentsOpen] = useState(false);
  const [tokensOpen, setTokensOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  if (!product) {
    return (
      <div
        className="flex flex-col items-center justify-center gap-3 py-16 font-mono text-xs text-muted-foreground"
        role={lookup.loading || lookup.notFound ? 'status' : 'alert'}
        data-testid="product-page-state"
      >
        {lookup.loading ? (
          <><Loader2 className="animate-spin w-5 h-5 text-primary opacity-60" aria-hidden="true" />Looking for this data product…</>
        ) : lookup.notFound ? (
          <>
            <span className="text-sm text-foreground font-semibold">Data product not found</span>
            <span>It may have been deleted, or it belongs to a project you are not a member of.</span>
            <Link to="/products" className="text-primary hover:underline">← back to data products</Link>
          </>
        ) : (
          <>
            <span className="text-sm text-foreground font-semibold">Couldn’t look for this data product</span>
            <span>
              {lookup.projectsFailed
                ? 'Your projects could not be read, so their products could not be searched for it.'
                : `The products of ${lookup.failedProjects.join(', ')} could not be read; it may be among them.`}
            </span>
            <button type="button" onClick={lookup.retry} className="text-primary hover:underline">Retry</button>
            <Link to="/products" className="text-primary hover:underline">← back to data products</Link>
          </>
        )}
      </div>
    );
  }

  const virtual = accessModeOf(product) === 'VIRTUAL';
  const resolved = resolveProductStatus(product.status, latest);
  const busy = starting || materializeBusy(product.status, latest, jobsRead.loaded);
  const clientBackend = suggestBackendUrl(window.location);

  const materialize = async () => {
    setStarting(true);
    setActionError(null);
    try {
      const { jobId } = await api.materializeProduct(product.projectId, product.id);
      await useJobsStore.getState().started(jobId);
    } catch (e: unknown) {
      setActionError(errorMessage(e, 'Failed to start materialization.'));
    } finally {
      setStarting(false);
    }
  };

  const downloadAll = async () => {
    const abort = new AbortController();
    downloadAbort.current = abort;
    setDownloading(true);
    setDownloadError(null);
    setDownloadNote(null);
    // A virtual product recomputes before it answers, so nothing moves at first; a materialized one's
    // file is on its way at once (D5).
    setDownloadProgress(virtual ? { phase: 'preparing', loaded: 0, total: null } : { phase: 'receiving', loaded: 0, total: null });
    const transfer = { signal: abort.signal, onProgress: setDownloadProgress };
    try {
      if (virtual) await api.exportOql(product.projectId, product.oql, 'csv', transfer);
      else if (product.snapshotId) await api.downloadProductSnapshot(product.id, product.snapshotId, `${tableNameOf(product)}.parquet`, transfer);
    } catch (e: unknown) {
      // Stopping the wait is the person's own act: said plainly, not as a failure.
      if (isCancelled(e)) setDownloadNote(errorMessage(e, 'Stopped waiting for the download.'));
      else setDownloadError(e);
    } finally {
      downloadAbort.current = null;
      setDownloadProgress(null);
      setDownloading(false);
    }
  };

  const remove = async () => {
    setDeleting(true);
    setDeleteError(null);
    try {
      // Announced by `http.ts`: the cached list re-reads itself (C7).
      await api.deleteProduct(product.projectId, product.id);
      setDeleteOpen(false);
      navigate('/products', { state: { focusProductAfterDelete: product.id, deletedProductName: product.name } });
    } catch (e: unknown) {
      // Kept in the dialog, where the decision was made, rather than behind it.
      setDeleteError(errorMessage(e, 'Failed to delete the product.'));
    } finally {
      setDeleting(false);
    }
  };

  const tabs: ObjectTab[] = TABS.map((t) => ({
    ...t,
    render: () => {
      switch (t.id) {
        case 'overview':
          return (
            <ProductOverview
              product={product}
              versions={versions}
              versionNumberById={versionNumberById}
              sources={{ data: sourcesQuery.data, error: sourcesQuery.error, loading: sourcesQuery.isFetching, retry: () => void sourcesQuery.refetch() }}
              cubesEnabled={cubesEnabled}
            />
          );
        case 'schema':
          return <ProductSchema product={product} />;
        case 'preview':
          return (
            <ProductPreview
              product={product}
              preview={preview}
              previewLoading={previewLoading}
              previewError={previewError}
              onRunPreview={() => loadPreview(product)}
              downloading={downloading}
              downloadError={downloadError}
              onDownloadAll={() => void downloadAll()}
              downloadProgress={downloadProgress}
              onStopDownload={() => downloadAbort.current?.abort()}
              downloadNote={downloadNote}
            />
          );
        case 'used-by':
          return (
            <ProductUsedBy
              product={product}
              usage={{ data: usageQuery.data, error: usageQuery.error, loading: usageQuery.isFetching, retry: () => void usageQuery.refetch() }}
            />
          );
        case 'access':
          return (
            <ProductAccess
              product={product}
              connection={connectionDetails(clientBackend.url)}
              connectionIsDevGuess={clientBackend.isDevGuess}
              projectHandle={projectHandle}
              onManageTokens={() => setTokensOpen(true)}
              onUseWithAgents={() => setAgentsOpen(true)}
            />
          );
        case 'history':
          return (
            <ProductHistory product={product} versionNumberById={versionNumberById} builds={builds} jobsRead={jobsRead} />
          );
      }
    },
  }));

  const actionClass = 'inline-flex items-center gap-1.5 rounded border border-border px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground disabled:opacity-50 disabled:cursor-not-allowed';

  return (
    <div className="flex flex-col gap-4 p-4 max-w-6xl mx-auto w-full flex-grow min-h-0">
      <ObjectPage
        testId="product-detail"
        idPrefix="product"
        kind="Data product"
        name={product.name}
        nameTestId="product-detail-name"
        icon={<Boxes size={14} className="text-primary" aria-hidden="true" />}
        back={{ label: 'Data products', to: '/products', state: { focusProduct: product.id } }}
        subtitle={
          // Not "served as" before a first build: nothing serves it yet.
          <span data-testid="product-served-as">
            {readable(product) ? 'served as ' : 'will be served as '}
            <code className="text-foreground">{projectHandle ? `${projectHandle}.` : ''}products.{tableNameOf(product)}</code>
            {readable(product) ? '' : ' once built'}
          </span>
        }
        status={
          <>
            <StatusBadge status={resolved.status as DataProductStatus} testId="product-status" title={resolved.reason ?? undefined} />
            <AccessBadge mode={accessModeOf(product)} />
          </>
        }
        actions={
          <>
            {!virtual && (
              <button
                type="button"
                data-testid="product-header-refresh"
                className={actionClass}
                disabled={busy}
                title={busy
                  ? 'A materialization of this product is running (see its card)'
                  : product.snapshotId
                    ? 'Re-run its query under the active schema and replace its snapshot'
                    : 'Run its query under the active schema and build its first snapshot'}
                {...readOnly}
                onClick={() => void materialize()}
              >
                {/* A product with no snapshot has nothing to refresh: its first build reads "Build". */}
                <RefreshCw size={11} aria-hidden="true" />{' '}
                {product.snapshotId ? (busy ? 'Refreshing…' : 'Refresh') : (busy ? 'Building…' : 'Build')}
              </button>
            )}
            <button type="button" data-testid="product-header-agents" className={actionClass} onClick={() => setAgentsOpen(true)}>
              ⌁ Use with agents
            </button>
            {/* Disabled with its reason rather than refused after a confirm (J6-F17): a star
                member goes with its cube (DataProductService.delete). */}
            <button
              type="button"
              data-testid="product-delete"
              className="inline-flex items-center gap-1.5 rounded border border-error/40 px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-error hover:bg-error/10 disabled:opacity-50 disabled:cursor-not-allowed disabled:text-muted-foreground disabled:border-border"
              disabled={!!product.memberOfCube}
              title={product.memberOfCube ? `Part of cube '${product.memberOfCube}' — ${cubeMemberDeleteNote(cubesEnabled)}` : undefined}
              {...readOnly}
              onClick={() => { setDeleteError(null); setDeleteOpen(true); }}
            >
              <Trash2 size={11} aria-hidden="true" /> Delete…
            </button>
          </>
        }
        notice={<>
          <ReadOnlyNote id="product-read-only" reason={readOnlyReason} className="mx-5 mt-3" />
          {(shownJob || actionError) && (
            <div className="px-5 py-3 border-b border-border bg-muted/10 shrink-0 space-y-2" data-testid="product-job">
              {actionError && <div role="alert" className="text-error text-[11px]">{actionError}</div>}
              {shownJob && (
                <JobCard
                  jobId={shownJob.id}
                  title={`materialize ${product.name}`}
                  onDismiss={() => useJobsStore.getState().dismiss(shownJob.id)}
                />
              )}
            </div>
          )}
        </>}
        tabs={tabs}
        activeTab={tab}
        onSelectTab={(id) => setTab(id)}
      />

      {deleteOpen && (
        // The one ConfirmDialog (C4): A12's typed-name product delete, folded in. A refusal stays
        // in the dialog, where the decision was made.
        <ConfirmDialog
          open
          {...productDeleteRequest(product, projectHandle)}
          busy={deleting}
          error={deleteError}
          onCancel={() => setDeleteOpen(false)}
          onConfirm={() => void remove()}
        />
      )}
      {agentsOpen && <UseWithAgentsDialog product={product} projectId={product.projectId} projectHandle={projectHandle} onClose={() => setAgentsOpen(false)} />}
      {tokensOpen && <ApiTokensDialog isOpen onClose={() => setTokensOpen(false)} />}
    </div>
  );
};
