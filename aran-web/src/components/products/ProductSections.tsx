import React from 'react';
import { Link } from 'react-router-dom';
import { ResultTable } from '@/components/ResultTable';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ErrorNotice } from '@/components/ErrorNotice';
import { TransferBar } from '@/components/ui/TransferBar';
import type { TransferProgress } from '@/lib/transfer';
import { Fact, Facts, SectionTitle } from '@/components/objectPage/ObjectPage';
import { JobCard } from '@/components/JobCard';
import { JobsReadState } from '@/components/JobsReadState';
import type { JobsRead } from '@/hooks/useJobsRead';
import { useCopyOutcome } from '@/hooks/useCopyOutcome';
import { accessModeOf, ACCESS_MODE_COPY, productDefinitionNote, productFailureCopy } from '@/lib/productAccessMode';
import {
  allRowsDownload, builtAgainstLabel, cubeMemberDeleteNote, downloadFailure, downloadRetryable, productDoors, productOriginOf, tableNameOf,
  versionLabel, HANDLE_UNKNOWN, type ConnectionDetails,
} from '@/lib/productDoors';
import {
  buildLeafWords, buildPlanningNote, buildSummary, leafFreshness, staleReason, USAGE_KIND_LABEL, virtualFreshnessSummary,
} from '@/lib/productFacts';
import { workbenchQueryPath, worksheetPath } from '@/lib/workbenchStorage';
import { docsUrl, type DocsPage } from '@/lib/docsLinks';
import { downloadResultCsv } from '@/lib/resultCsv';
import { formatCount, formatDateTime, formatDuration } from '@/lib/format';
import { Time } from '@/components/ui/Time';
import { Table, type TableColumn } from '@/components/ui/Table';
import { jobDurationMs, jobFailureReason } from '@/lib/jobs';
import { errorMessage } from '@/lib/errors';
import { datasetPath } from '@/lib/objectPaths';
import type {
  DataProduct, Job, ProductSources, ProductUsage, ProductUsageKind, QueryRunResult, ResultColumn, SchemaVersion,
} from '@/services/types';

/**
 * A data product's page, section by section (UI Tier C1, audit J6-F8/J6-F9). Presentational —
 * the page (`views/ProductPage.tsx`) owns the reads — so each section's states render directly in
 * tests: what it reads and how fresh each source is (J6-F2), why it is STALE (J6-F12), its
 * columns, the explicit live preview (J6-F19), who reads it and how, how to connect (J6-F4), and
 * its builds.
 */

/** Rows a product preview asks for — a page, and said to be one (R5). */
export const PREVIEW_ROWS = 100;

/** A server read a section shows: its answer, or its failure with a Retry, or that it is on its way. */
export interface Loadable<T> {
  data: T | undefined;
  error: unknown;
  loading: boolean;
  retry: () => void;
}

const LoadFailure: React.FC<{ what: string; error: unknown; onRetry: () => void; testId?: string }> = ({ what, error, onRetry, testId }) => (
  <ErrorBanner
    title={`Couldn’t load ${what}`}
    testId={testId}
    onRetry={onRetry}
  >
    {errorMessage(error, 'the request failed')}
  </ErrorBanner>
);

/**
 * A value a user pastes into another tool, with a copy button that reports what really happened —
 * a refused clipboard (an insecure origin, a denied permission) says so instead of "copied".
 */
const CopyableCode: React.FC<{ value: string; label: string; testId: string; inline?: boolean }> = ({
  value, label, testId, inline,
}) => {
  const { outcome, copy } = useCopyOutcome(value, { resetMs: 2500, failResetMs: 2500 });
  const Wrapper = inline ? 'span' : 'div';
  return (
    <Wrapper className={inline ? 'inline-flex items-baseline gap-1.5' : 'flex items-start gap-2 min-w-0'}>
      <code className="text-foreground break-all" data-testid={testId}>{value}</code>
      <button
        type="button"
        className="shrink-0 text-[10px] px-1.5 py-px border border-border rounded hover:border-primary hover:text-primary"
        aria-label={`Copy ${label}`}
        onClick={() => void copy()}
      >
        {outcome === 'copied' ? '✓ copied' : outcome === 'failed' ? 'copy failed — select it' : '⎘ copy'}
      </button>
      <span role="status" className="sr-only">
        {outcome === 'copied' ? `Copied ${label}` : outcome === 'failed' ? `Could not copy ${label}` : ''}
      </span>
    </Wrapper>
  );
};

/** A link into the user docs, which open in a new tab and say so. */
const DocsLink: React.FC<{ page: DocsPage; children: React.ReactNode }> = ({ page, children }) => (
  <a href={docsUrl(page)} target="_blank" rel="noopener noreferrer" className="text-primary hover:underline">
    {children} ↗<span className="sr-only"> (opens in a new tab)</span>
  </a>
);

/** A dataset a product reads, linked to its page when it still has a name, and where it lives. */
const LeafDataset: React.FC<{ leaf: { datasetId: string; datasetName: string | null; repositoryName: string | null } }> = ({ leaf }) => (
  <div className="flex flex-wrap items-baseline gap-x-2">
    {leaf.datasetName ? (
      <Link className="text-primary hover:underline font-mono" to={datasetPath(leaf.datasetId)}>
        {leaf.datasetName}
      </Link>
    ) : (
      <span className="font-mono text-muted-foreground">{leaf.datasetId}</span>
    )}
    {leaf.repositoryName && <span className="text-muted-foreground">in {leaf.repositoryName}</span>}
  </div>
);

// ── Overview ────────────────────────────────────────────────────────────────

interface OverviewProps {
  product: DataProduct;
  versions: readonly SchemaVersion[];
  versionNumberById: Record<string, number>;
  sources: Loadable<ProductSources>;
  /** Whether this installation has cubes turned on: a cube member's note says how it can be deleted. */
  cubesEnabled: boolean;
  now?: number;
}

export const ProductOverview: React.FC<OverviewProps> = ({
  product: p, versions, versionNumberById, sources, cubesEnabled, now,
}) => {
  const { outcome: snapshotCopy, copy: copySnapshot } = useCopyOutcome(p.snapshotId ?? '', {
    resetMs: 2500, failResetMs: 2500,
  });
  const virtual = accessModeOf(p) === 'VIRTUAL';
  const active = versions.find((v) => v.status === 'ACTIVE');
  const provenance = builtAgainstLabel(p, versionNumberById);
  const origin = productOriginOf(p);
  const stale = staleReason(p, versions);
  return (
    <div className="space-y-5 text-[12px]">
      {p.description && <p className="text-foreground">{p.description}</p>}

      {stale && (
        // Why it is STALE, not only that it is (J6-F12).
        <div role="status" data-testid="product-stale-reason" className="border border-warning/40 bg-warning/5 rounded p-3 text-foreground">
          {stale}
        </div>
      )}
      {p.lastError && (
        // Worded by mode (review of C1): a VIRTUAL product is never built, so its failure is its
        // query no longer resolving, with the ways out that mode has — never "refresh".
        <div role="alert" data-testid="product-last-error" className="border border-error/40 bg-error/10 rounded p-3 text-foreground space-y-1">
          <div><span className="font-semibold">{productFailureCopy(p).lead}</span>{p.lastError}</div>
          <div className="text-muted-foreground">{productFailureCopy(p).waysOut}</div>
        </div>
      )}

      <Facts>
        <Fact label="Mode">
          {productDefinitionNote(accessModeOf(p), versionLabel(p.schemaVersionId, versionNumberById),
            active ? `v${active.versionNumber}` : null)}
        </Fact>
        {provenance && (
          // What the rows mean (UI-OD12): a refresh runs under ACTIVE, so the build's version, not
          // the definition-time one, is the provenance a reader needs — dbt Cloud shows the run a
          // model was last built by, Foundry a dataset's build.
          <Fact label="Schema version"><span data-testid="product-built-against">{provenance}</span></Fact>
        )}
        <Fact label={virtual ? 'Rows' : 'Rows (last build)'}>
          {virtual ? ACCESS_MODE_COPY.VIRTUAL.rowFreshness : p.rowCount !== null ? formatCount(p.rowCount) : '—'}
        </Fact>
        {!virtual && (
          <Fact label="Data as of">{p.materializedAt ? <Time at={p.materializedAt} /> : 'never built'}</Fact>
        )}
        <Fact label="Created">
          <span data-testid="product-created">
            <Time at={p.createdAt} />
            {p.createdByName ? ` by ${p.createdByName}` : p.createdBy ? ' by a former member' : ''}
          </span>
        </Fact>
        {p.memberOfCube && (
          <Fact label="Cube">
            <span data-testid="product-cube-member">
              Part of cube <span className="text-foreground font-semibold">{p.memberOfCube}</span> — {cubeMemberDeleteNote(cubesEnabled)}
            </span>
          </Fact>
        )}
        {p.snapshotId && (
          <Fact label="Snapshot">
            <span className="inline-flex items-center gap-2">
              <code className="text-foreground">{p.snapshotId}</code>
              <button
                type="button"
                className="text-[10px] px-2 py-0.5 border border-border rounded hover:border-primary hover:text-primary"
                onClick={() => void copySnapshot()}
              >
                {snapshotCopy === 'copied' ? '✓ copied' : snapshotCopy === 'failed' ? 'couldn’t copy — select it' : '⎘ copy'}
              </button>
            </span>
          </Fact>
        )}
      </Facts>

      <section>
        <SectionTitle
          right={
            <Link className="text-primary hover:underline" data-testid="product-open-workbench"
              to={workbenchQueryPath(p.oql, p.name, versionNumberById[p.schemaVersionId] ?? null)}
              title="Opens this definition in a new tab of the workbench; nothing you typed there is replaced">
              Open in workbench
            </Link>
          }
        >
          Definition (OQL)
        </SectionTitle>
        {/* Lineage (W-B10) and the way back to the text: the worksheet it came from, as it is
            now, and its definition in a new workbench tab (R2 — nothing typed is replaced).
            dbt Cloud links a model to its source file; Foundry a dataset to the code that built it. */}
        {origin?.kind === 'worksheet' && (
          <div className="text-muted-foreground mb-1" data-testid="product-origin">
            From worksheet{' '}
            <Link className="text-primary hover:underline" data-testid="product-origin-link"
              to={worksheetPath(p.projectId, origin.worksheetId, origin.tabId)}>“{origin.title}”</Link>
            {origin.tabTitle && <>, tab “{origin.tabTitle}”</>}
          </div>
        )}
        {origin?.kind === 'deleted' && (
          <div className="text-muted-foreground mb-1" data-testid="product-origin">From a worksheet since deleted</div>
        )}
        <pre className="bg-muted/30 border border-border rounded p-3 overflow-x-auto text-foreground whitespace-pre-wrap font-mono text-[11px]">
          {p.oql}
        </pre>
      </section>

      {!virtual && <ProductBuildAccount product={p} />}

      <ProductSourcesList product={p} sources={sources} now={now} />
    </div>
  );
};

/**
 * What the product's last build actually read (UI Tier D6, audit J6-F16): each dataset live or from
 * a named lake copy of a stated age, and whether the planner ran out of budget. The page used to say
 * "products over federated datasets materialize from the live source" — placement may have served an
 * Every-refreshed copy, and a plan cut short was only logged. This is the build's own record, so it
 * is the past ("what it read"), where the section below is the future ("what a refresh would read").
 *
 * A product whose build has no record says so, and why: built before builds kept one (V52), or a
 * later build whose record is missing (`buildProvenanceUnavailable` — "before builds kept that"
 * would be false there). Absence is never rendered as "all live". A VIRTUAL product has no build
 * and gets neither.
 */
const ProductBuildAccount: React.FC<{ product: DataProduct }> = ({ product: p }) => {
  if (!p.snapshotId) return null; // never built: nothing was read yet
  const build = p.build ?? null;
  if (!build) {
    return (
      <p data-testid="product-build-unrecorded" className="text-muted-foreground">
        {p.buildProvenanceUnavailable
          ? 'How its last build read its sources is not known: this build did not record how it read its sources. The next refresh records it again.'
          : 'How its last build read its sources was not recorded — it was built before builds kept that. A refresh records it.'}
      </p>
    );
  }
  const planning = buildPlanningNote(build.planning);
  return (
    <section data-testid="product-build-account" aria-labelledby="product-build-title">
      <SectionTitle right="recorded by the build">
        <span id="product-build-title">How its last build read its sources</span>
      </SectionTitle>
      <p className="mb-2 text-foreground" data-testid="product-build-summary">{buildSummary(build.leaves)}</p>
      {planning && (
        // A fact about the build's plan, not an alert: nothing is wrong with the rows.
        <div role="status" data-testid="product-build-planning" className="mb-2 border border-warning/40 bg-warning/5 rounded p-3 text-foreground">
          {planning}
        </div>
      )}
      <ul className="space-y-2">
        {build.leaves.map((leaf) => (
          <li key={leaf.datasetId} className="border border-border rounded px-3 py-2" data-testid={`product-build-source-${leaf.datasetName ?? leaf.datasetId}`}>
            <LeafDataset leaf={leaf} />
            <div className="text-muted-foreground">{buildLeafWords(leaf, p.materializedAt)}</div>
            {leaf.reason && <div className="text-muted-foreground">Chosen by the planner: {leaf.reason}</div>}
          </li>
        ))}
      </ul>
    </section>
  );
};

/**
 * What the product reads under the ACTIVE schema, each with how fresh it is (J6-F2): a VIRTUAL
 * product is "live" only when every source is; a month-old upload says it is a month old.
 */
export const ProductSourcesList: React.FC<{ product: DataProduct; sources: Loadable<ProductSources>; now?: number }> = ({
  product, sources, now,
}) => {
  const virtual = accessModeOf(product) === 'VIRTUAL';
  // A MATERIALIZED product serves its snapshot: what its query plans to read now is what its NEXT
  // refresh would read, and a plan that fails stops a refresh, not the reads (review of C1) — the
  // snapshot keeps being served. Only a VIRTUAL product reads these sources on every read.
  const unplanned = virtual
    ? { role: 'alert' as const, tone: 'border-error/40 bg-error/10', text: 'Its query no longer plans against the active schema, so every read of it fails:' }
    : product.snapshotId
      ? { role: 'status' as const, tone: 'border-warning/40 bg-warning/5', text: 'Its query no longer plans against the active schema, so a refresh would fail; it keeps serving its last snapshot:' }
      : { role: 'alert' as const, tone: 'border-error/40 bg-error/10', text: 'Its query no longer plans against the active schema, so it cannot be built:' };
  return (
    <section data-testid="product-sources">
      <SectionTitle right="planned under the active schema — not run">{virtual ? 'Reads from' : 'A refresh would read from'}</SectionTitle>
      {sources.error != null && !sources.loading ? (
        <LoadFailure what="what it reads" error={sources.error} onRetry={sources.retry} testId="product-sources-error" />
      ) : !sources.data ? (
        <p role="status" className="text-muted-foreground">Planning its query to see what it reads…</p>
      ) : !sources.data.planned ? (
        <div role={unplanned.role} data-testid="product-sources-unplanned" className={`border ${unplanned.tone} rounded p-3 text-foreground`}>
          {unplanned.text} {sources.data.reason}
        </div>
      ) : sources.data.leaves.length === 0 ? (
        <p className="text-muted-foreground">Its plan reads no dataset.</p>
      ) : (
        <>
          {virtual ? (
            <p className="mb-2 text-foreground" data-testid="product-freshness-summary">
              {virtualFreshnessSummary(sources.data.leaves, now, sources.data)}
            </p>
          ) : (
            <p className="mb-2 text-muted-foreground" data-testid="product-freshness-summary">
              Its rows are as of its last build (“Data as of” above); the ages below are those of what a refresh would read now.
            </p>
          )}
          <ul className="space-y-2">
            {sources.data.leaves.map((leaf) => (
              <li key={leaf.datasetId} className="border border-border rounded px-3 py-2" data-testid={`product-source-${leaf.datasetName ?? leaf.datasetId}`}>
                <LeafDataset leaf={leaf} />
                <div className="text-muted-foreground">{leafFreshness(leaf, now, virtual ? 'VIRTUAL' : 'MATERIALIZED', sources.data)}</div>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
};

// ── Schema ──────────────────────────────────────────────────────────────────

// Listed in the order they were recorded until a heading is pressed.
const SCHEMA_COLUMNS: TableColumn<ResultColumn>[] = [
  { key: 'name', label: 'column', sortValue: true },
  { key: 'typeName', label: 'type', sortValue: true },
];

/** Its columns as recorded (J6-F9) — at the last build, or at definition for a VIRTUAL product. */
export const ProductSchema: React.FC<{ product: DataProduct }> = ({ product: p }) => {
  const columns = p.columns ?? [];
  const virtual = accessModeOf(p) === 'VIRTUAL';
  if (columns.length === 0) {
    return (
      <p className="text-[12px] text-muted-foreground" data-testid="product-schema-empty">
        {virtual
          ? 'No columns were recorded when it was defined.'
          : !p.snapshotId
            ? 'Not built yet — its columns are recorded by its first build.'
            : 'Built before builds recorded their columns — refresh it once and they appear here.'}
      </p>
    );
  }
  return (
    <section>
      <SectionTitle right={virtual ? 'as planned at definition' : 'as recorded by its last build'}>
        {columns.length} column{columns.length === 1 ? '' : 's'}
      </SectionTitle>
      <Table
        caption="Product columns"
        testId="product-columns"
        className="min-w-[32rem] font-mono"
        columns={SCHEMA_COLUMNS}
        rows={columns}
        rowKey={(c) => c.name}
        renderCell={{
          name: (c) => <span className="text-foreground">{c.name}</span>,
          typeName: (c) => <span className="text-muted-foreground">{c.typeName}</span>,
        }}
      />
    </section>
  );
};

// ── Preview ─────────────────────────────────────────────────────────────────

interface PreviewProps {
  product: DataProduct;
  preview: QueryRunResult | null;
  previewLoading: boolean;
  previewError: string | null;
  onRunPreview: () => void;
  downloading: boolean;
  /** The failed download (an ApiError, usually); null when none. */
  downloadError: unknown;
  onDownloadAll: () => void;
  /** How far the download in flight has got (UI Tier D5, J8-F21); null when none is running. */
  downloadProgress?: TransferProgress | null;
  /** The person stops waiting: ends the download, never the work behind it (D7). */
  onStopDownload?: () => void;
  /** What a stopped download says — the person's own act, so a note, not an error. */
  downloadNote?: string | null;
}

export const ProductPreview: React.FC<PreviewProps> = ({
  product: detail, preview, previewLoading, previewError, onRunPreview, downloading, downloadError, onDownloadAll,
  downloadProgress = null, onStopDownload, downloadNote = null,
}) => {
  const virtual = accessModeOf(detail) === 'VIRTUAL';
  const allRows = allRowsDownload(detail);
  return (
    <div className="space-y-4 font-mono text-[11px]">
      <div>
        <div className="text-[10px] text-muted-foreground mb-1 uppercase tracking-wider">
          preview · {ACCESS_MODE_COPY[virtual ? 'VIRTUAL' : 'MATERIALIZED'].previewHeader}
        </div>
        {!virtual && !detail.snapshotId ? (
          <div className="text-muted-foreground">Not built yet — build it to create the first snapshot.</div>
        ) : previewLoading ? (
          <div className="text-muted-foreground" role="status">loading preview…</div>
        ) : previewError ? (
          <div role="alert" className="border border-error/40 bg-error/10 rounded p-3 text-foreground space-y-2">
            <div>{previewError}</div>
            {virtual && (
              <button type="button" className="text-primary hover:underline" onClick={onRunPreview}>retry live preview</button>
            )}
          </div>
        ) : preview ? (
          // A VIRTUAL product's preview is a LIVE re-execution, so its row count is the only place
          // the browser can watch live denial-constraint enforcement happen (V37's whole reason to
          // exist). Testid'd so a spec reads this table and not the products list.
          <>
            <div className="text-[10px] text-muted-foreground mb-1" data-testid="product-preview-scope">
              {formatCount(preview.rowCount)} row{preview.rowCount === 1 ? '' : 's'} shown
              {(preview.hasMore ?? preview.truncated) ? ` — the first ${PREVIEW_ROWS}; download for every row` : ''}
            </div>
            <div className="overflow-x-auto" data-testid="product-preview">
              <ResultTable result={preview} />
            </div>
          </>
        ) : virtual ? (
          // An explicit gesture (J6-F19): opening the product used to run the whole OQL live,
          // possibly against production sources. Databricks and Snowsight preview a view only
          // when asked.
          <button
            type="button"
            data-testid="product-preview-run"
            className="text-[10px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary"
            onClick={onRunPreview}
          >
            ▶ run live preview — queries its sources now (first {PREVIEW_ROWS} rows)
          </button>
        ) : null}
      </div>

      {/* Getting the data out (J6-F4): this page is what is on screen; every row is the snapshot
          itself for a MATERIALIZED product (Aran's own gated file route — no lake URL leaves the
          server), or a live recompute for a VIRTUAL one. */}
      <div className="flex flex-wrap items-center gap-2" data-testid="product-download">
        <span className="text-[10px] text-muted-foreground uppercase tracking-wider">download</span>
        <button
          type="button"
          data-testid="product-download-page"
          className="text-[10px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary disabled:opacity-40 disabled:cursor-not-allowed"
          disabled={!preview}
          title={preview ? undefined : 'Load the preview first'}
          onClick={() => preview && downloadResultCsv(preview, `${tableNameOf(detail)}-preview.csv`)}
        >
          ⤓ this page · CSV
        </button>
        <button
          type="button"
          data-testid="product-download-all"
          className="text-[10px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary disabled:opacity-40 disabled:cursor-not-allowed"
          disabled={!allRows.available || downloading}
          title={allRows.available ? undefined : allRows.reason}
          onClick={onDownloadAll}
        >
          {downloading ? 'downloading…' : virtual ? '⤓ all rows · CSV (recomputed live)' : '⤓ all rows · parquet'}
        </button>
        {downloadError != null && (
          // The page's error block (ErrorNotice), not a bare alert span: what failed, the server's
          // sentence (the licence's, the 404's), the reference support needs, and Retry only where
          // it can succeed — never on a licence refusal (Tier D merge review).
          <div className="basis-full">
            <ErrorNotice compact testId="product-download-error" title="Couldn't download every row"
              error={downloadFailure(downloadError)}
              onRetry={downloadRetryable(downloadError) ? onDownloadAll : undefined} />
          </div>
        )}
        {downloadNote && !downloading && <span role="status" data-testid="product-download-note" className="text-muted-foreground">{downloadNote}</span>}
        {downloadProgress && (
          <TransferBar
            className="basis-full"
            testId="product-download-progress"
            progress={downloadProgress}
            label={virtual ? 'Downloading every row as CSV' : `Downloading ${tableNameOf(detail)}.parquet`}
            preparingNote="Aran recomputes the product first, then sends the file. Stopping ends your wait only — the query keeps running on the server."
            onStop={onStopDownload}
            stopLabel={downloadProgress.phase === 'preparing' ? 'Stop waiting' : 'Stop download'}
            stopTitle={downloadProgress.phase === 'preparing'
              ? 'Ends your wait. The query keeps running on the server; no file is downloaded.'
              : 'Stops this download. Nothing is saved.'}
          />
        )}
      </div>
    </div>
  );
};

// ── Used by ─────────────────────────────────────────────────────────────────

const USAGE_COLUMNS: TableColumn<ProductUsageKind>[] = [
  // A label as long as "previews — this page or an agent’s read_product" wraps rather than widening the table.
  { key: 'how', label: 'how', wrap: true },
  { key: 'events', label: 'reads', align: 'right', num: true, sortValue: true },
  { key: 'rows', label: 'rows', align: 'right', num: true, sortValue: true },
  { key: 'lastAt', label: 'last', sortValue: true },
];

/**
 * Who reads it, and how (J6-F9), from the metered reads of the last days the page asked for — and
 * the cube it belongs to. What the count leaves out is said, so a zero is not taken for "unused".
 */
export const ProductUsedBy: React.FC<{ product: DataProduct; usage: Loadable<ProductUsage> }> = ({ product, usage }) => {
  const reads = usage.data?.byKind.filter((k) => k.kind !== 'MATERIALIZE') ?? [];
  const readers = usage.data?.readers ?? [];
  return (
    <div className="space-y-5 text-[12px]" data-testid="product-used-by">
      {product.memberOfCube && (
        <p>Part of cube <span className="font-semibold">{product.memberOfCube}</span> — its star reads this product.</p>
      )}
      <section>
        <SectionTitle right={usage.data ? `last ${usage.data.days} days` : undefined}>Reads</SectionTitle>
        {usage.error != null && !usage.loading ? (
          <LoadFailure what="who reads it" error={usage.error} onRetry={usage.retry} testId="product-usage-error" />
        ) : !usage.data ? (
          <p role="status" className="text-muted-foreground">Reading its metered reads…</p>
        ) : reads.length === 0 ? (
          <p className="text-muted-foreground" data-testid="product-usage-none">
            Nobody read it in the last {usage.data.days} days through JDBC, Iceberg, a preview or an agent.
          </p>
        ) : (
          <Table
            caption="Reads by kind"
            testId="product-usage-kinds"
            className="min-w-[32rem] font-mono"
            columns={USAGE_COLUMNS}
            rows={reads}
            rowKey={(k) => k.kind}
            renderCell={{
              how: (k) => <span className="text-foreground">{USAGE_KIND_LABEL[k.kind] ?? k.kind}</span>,
              events: (k) => formatCount(k.events),
              rows: (k) => formatCount(k.rows),
              lastAt: (k) => <span className="text-muted-foreground">{k.lastAt ? <Time at={k.lastAt} /> : '—'}</span>,
            }}
          />
        )}
      </section>
      {usage.data && readers.length > 0 && (
        <section>
          <SectionTitle>Who read it</SectionTitle>
          <ul className="space-y-1" data-testid="product-readers">
            {readers.map((r) => (
              <li key={r.userId ?? 'nobody'} className="flex flex-wrap gap-x-2">
                <span className="text-foreground">{r.userId === null ? 'Not attributed to a person' : r.name ?? 'a former member'}</span>
                <span className="text-muted-foreground">
                  {formatCount(r.events)} time{r.events === 1 ? '' : 's'}{r.lastAt ? `, last ${formatDateTime(r.lastAt)}` : ''}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="text-[11px] text-muted-foreground">
        Counted from what Aran meters: a JDBC statement that reads several products is counted for none of them, and reads
        before this was recorded are not counted.
      </p>
    </div>
  );
};

// ── Access ──────────────────────────────────────────────────────────────────

interface AccessProps {
  product: DataProduct;
  connection: ConnectionDetails;
  connectionIsDevGuess: boolean;
  /** The product's project handle: its JDBC catalog and Iceberg warehouse. Absent when not known. */
  projectHandle?: string;
  onManageTokens: () => void;
  onUseWithAgents: () => void;
}

/**
 * Where it can be read from, and how to get there (J6-F4): the served table name is normalised and
 * may carry a suffix, so it is shown rather than guessed from the product name, beside the URL,
 * driver and catalog a client needs — Databricks' "Connection details", Snowsight's "Connect a
 * tool", each value copyable, each door linked to its guide.
 */
export const ProductAccess: React.FC<AccessProps> = ({
  product: detail, connection, connectionIsDevGuess, projectHandle, onManageTokens, onUseWithAgents,
}) => {
  const doors = productDoors(detail, projectHandle);
  return (
    <div data-testid="product-connect" className="font-mono text-[11px]">
      <div className="text-[10px] text-muted-foreground mb-1 uppercase tracking-wider">connect</div>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2">
        <dt className="text-muted-foreground">Project</dt>
        <dd className="space-y-1 min-w-0">
          {projectHandle
            ? <CopyableCode value={projectHandle} label="the project handle" testId="product-connect-handle" />
            : <div className="text-muted-foreground" data-testid="product-connect-handle-unknown">{HANDLE_UNKNOWN}</div>}
          <div className="text-muted-foreground">
            the JDBC catalog, the Iceberg warehouse and the Python SDK’s project_id
          </div>
        </dd>
        <dt className="text-muted-foreground">JDBC</dt>
        <dd className="space-y-1 min-w-0">
          {doors.jdbc
            ? <CopyableCode value={doors.jdbc} label="the SQL statement" testId="product-connect-jdbc" />
            : <div className="text-muted-foreground">not a table yet — build it to create its first snapshot</div>}
          <CopyableCode value={connection.jdbcUrl} label="the JDBC URL" testId="product-connect-jdbc-url" />
          <div className="text-muted-foreground">
            driver <code className="text-foreground" data-testid="product-connect-jdbc-driver">{connection.jdbcDriverClass}</code>
            {' '}({connection.jdbcDriverArtifact}) · <DocsLink page="tools/jdbc">JDBC guide</DocsLink>
          </div>
        </dd>
        <dt className="text-muted-foreground">Iceberg</dt>
        <dd className="space-y-1 min-w-0">
          {doors.iceberg.served ? (
            <>
              <CopyableCode value={doors.iceberg.table} label="the Iceberg table" testId="product-connect-iceberg-table" />
              <div className="text-muted-foreground">
                REST catalog <CopyableCode inline value={connection.icebergCatalogUri} label="the Iceberg catalog URI" testId="product-connect-iceberg-uri" />
                {' '}· namespace <code className="text-foreground">{connection.icebergNamespace}</code>
              </div>
              <div className="text-muted-foreground">
                warehouse{' '}
                {projectHandle
                  ? <CopyableCode inline value={projectHandle} label="the Iceberg warehouse" testId="product-connect-iceberg-warehouse" />
                  : <span data-testid="product-connect-iceberg-warehouse-unknown">{HANDLE_UNKNOWN}</span>}
              </div>
            </>
          ) : (
            <div className="text-muted-foreground" data-testid="product-connect-iceberg-unserved">{doors.iceberg.reason}</div>
          )}
          <div className="text-muted-foreground"><DocsLink page="tools/iceberg">Iceberg guide</DocsLink></div>
        </dd>
        <dt className="text-muted-foreground">Agents</dt>
        <dd>
          <button type="button" className="text-primary hover:underline" onClick={onUseWithAgents}>
            use with agents (MCP) →
          </button>
        </dd>
        <dt className="text-muted-foreground">Token</dt>
        <dd className="text-muted-foreground">
          Every door authenticates with an API token (<span className="text-foreground">READ</span> is enough) — it
          is the password in the JDBC URL and the bearer token for Iceberg.{' '}
          <button type="button" className="text-primary hover:underline" onClick={onManageTokens} data-testid="product-connect-tokens">
            create or manage API tokens
          </button>
          {' '}(also under your account menu › API Tokens).
        </dd>
        <dt className="text-muted-foreground">Who</dt>
        <dd className="text-muted-foreground">
          Every member of its project can read it here and through each door with their own token; a token carries its
          owner’s access, no more.
        </dd>
      </dl>
      {connectionIsDevGuess && (
        <div className="mt-2 text-warning" data-testid="product-connect-dev-note">
          This page is on the Vite dev server, which proxies the API; the URLs above point at the
          backend itself — correct the host if yours runs elsewhere.
        </div>
      )}
    </div>
  );
};

// ── History ─────────────────────────────────────────────────────────────────

interface HistoryProps {
  product: DataProduct;
  versionNumberById: Record<string, number>;
  /** Its materialize jobs among the jobs the page knows (the workspace's recent ones), newest first. */
  builds: readonly Job[];
  /** The jobs list's read — until it has answered, "no builds" is not a claim the page can make. */
  jobsRead: JobsRead;
  onJobDone?: () => void;
}

export const ProductHistory: React.FC<HistoryProps> = ({ product: p, versionNumberById, builds, jobsRead, onJobDone }) => (
  <div className="space-y-4 text-[12px]" data-testid="product-history">
    <ol className="space-y-2">
      {builds.map((job) => (
        <li key={job.id} className="border border-border rounded px-3 py-2" data-testid="product-build">
          {job.status === 'RUNNING' || job.status === 'PENDING' ? (
            <JobCard jobId={job.id} title={`materialize ${p.name}`} onDone={onJobDone} />
          ) : (
            <div className="flex flex-wrap items-baseline gap-x-3">
              <span className={job.status === 'SUCCEEDED' ? 'text-foreground' : 'text-error font-semibold'}>
                {job.status === 'SUCCEEDED' ? 'Built' : job.status === 'CANCELLED' ? 'Build cancelled' : 'Build failed'}
              </span>
              <Time at={job.finishedAt ?? job.createdAt} className="text-muted-foreground" />
              {jobDurationMs(job) != null && <span className="text-muted-foreground">in {formatDuration(jobDurationMs(job)!)}</span>}
              {job.result?.rowCount && <span className="text-muted-foreground">{formatCount(Number(job.result.rowCount))} rows</span>}
              {job.status !== 'SUCCEEDED' && <div className="basis-full text-error">{jobFailureReason(job)}</div>}
            </div>
          )}
        </li>
      ))}
      <li className="border border-border rounded px-3 py-2">
        <span className="text-foreground">Defined</span>{' '}
        <span className="text-muted-foreground">
          {formatDateTime(p.createdAt)} against schema {versionLabel(p.schemaVersionId, versionNumberById)}
          {p.createdByName ? ` by ${p.createdByName}` : ''}
        </span>
      </li>
    </ol>
    {!jobsRead.loaded ? (
      <JobsReadState read={jobsRead} testId="product-history-jobs-error" />
    ) : (
      <p className="text-[11px] text-muted-foreground">
        {accessModeOf(p) === 'VIRTUAL'
          ? 'A virtual product is never built: each read recomputes it.'
          : 'Builds listed are the ones among the workspace’s most recent jobs; an older one is not shown here.'}
      </p>
    )}
  </div>
);
