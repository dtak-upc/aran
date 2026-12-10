import React, { useMemo, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { Boxes, Loader2 } from 'lucide-react';
import { api } from '@/services/api';
import { useProductReferences, useQueryCatalog } from '@/hooks/queries';
import { usePageObject } from '@/stores/navigationStore';
import useProjectsStore, { useSchemaProject, type SchemaProject } from '@/stores/projectsStore';
import { projectShownName } from '@/lib/projectAccess';
import { SchemaProjectNotice } from '@/components/SchemaProjectNotice';
import { useObjectTab } from '@/hooks/useObjectTab';
import { ObjectPage, Fact, Facts, SectionTitle, type ObjectTab } from '@/components/objectPage/ObjectPage';
import { CmdHeader } from '@/components/CmdHeader';
import { ErrorBanner } from '@/components/ui/ErrorBanner';
import { ResultTable } from '@/components/ResultTable';
import { Table, type TableColumn } from '@/components/ui/Table';
import { StatusBadge } from '@/components/products/ProductBadges';
import { classByName, classPath, datasetPath, productPath } from '@/lib/objectPaths';
import { accessLabel, copyAgeLabel } from '@/lib/sourcesRead';
import { joinTierNote } from '@/lib/joinTier';
import { oqlName } from '@/lib/oqlFindings';
import { workbenchQueryPath } from '@/lib/workbenchStorage';
import { errorMessage } from '@/lib/errors';
import { localName } from '@/lib/iri';
import type { CatalogClass, ProductReference, QueryCatalog, QueryRunResult } from '@/services/types';

import { formatCount, formatEstimate } from '@/lib/format';
/**
 * The integrated classes of the active schema (`/classes`) and each one's own page
 * (`/classes/:name`, UI Tier C1, audit J4-F19: "before merging IPaper with a new source, nowhere
 * shows what feeds it and what depends on it"). Everything here is read from the query engine's
 * catalog of the ACTIVE version and the products' references — nothing is run until Preview asks.
 *
 * Exemplars: Foundry's object-type page (backing datasets, properties, links, dependents) and dbt
 * Cloud's model page (upstream sources, columns, downstream exposures).
 */
export const ClassesView: React.FC = () => {
  const { name } = useParams<{ name: string }>();
  // Keyed by name: /classes/A → /classes/B (a join link, the palette, back/forward) reuses this
  // route element, and the page's state — a preview read, its "all of its rows" scope — is class
  // A's. Without the key class B's Preview showed A's rows under B's name (review 2 of C1).
  return name ? <ClassPage key={name} name={name} /> : <ClassList />;
};

const PREVIEW_ROWS = 100;

/**
 * What the preview's row count is (R5). The preview asks for `LIMIT 100`, so the engine sees exactly
 * 100 rows and reports no more — "100 rows shown" alone read as the class's size (review of C1).
 * A count that reaches the limit is the first rows of possibly more.
 */
function previewScope(result: Pick<QueryRunResult, 'rowCount' | 'hasMore' | 'truncated'>): string {
  const shown = `${formatCount(result.rowCount)} row${result.rowCount === 1 ? '' : 's'} shown`;
  return result.rowCount >= PREVIEW_ROWS || (result.hasMore ?? result.truncated)
    ? `${shown} — the first ${PREVIEW_ROWS}; the class may have more (its estimate is on the Overview)`
    : `${shown} — all of its rows`;
}

/** What the catalog read says while it has no answer: loading, or why it failed, with Retry. */
const CatalogState: React.FC<{ error: unknown; onRetry: () => void; project: SchemaProject }> = ({ error, onRetry, project }) =>
  // Each project has a schema of its own, so with no project chosen there is nothing to read.
  project.state !== 'chosen' ? (
    <SchemaProjectNotice project={project} testId="classes-no-project" />
  ) : error != null ? (
    <ErrorBanner
      title="Couldn’t read the active schema"
      testId="classes-load-error"
      onRetry={onRetry}
    >
      {errorMessage(error, 'the request failed')}
    </ErrorBanner>
  ) : (
    <p role="status" className="flex items-center gap-2 text-[12px] text-muted-foreground">
      <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" /> Reading the active schema…
    </p>
  );

/** The products whose OQL reads a class, from the references read (resolving ones only). */
function readersOf(cls: CatalogClass, refs: readonly ProductReference[] | undefined): ProductReference[] {
  return (refs ?? []).filter((r) => r.resolves && r.classIris.includes(cls.iri));
}

/**
 * The products column's cell: a count once the references are read; "…" while they are; and a
 * failed read says so rather than "—", which reads as "none" (review of C1).
 */
function productsCell(readers: number | null, failed: boolean): React.ReactNode {
  if (readers !== null) return readers;
  if (failed) return <span title="Not read — the read of which products use each class failed" data-testid="classes-products-unread">not read</span>;
  return <span title="Reading which products use each class">…</span>;
}

/** A class of the list, with how many products read it once the references are read. */
interface ClassRow {
  cls: CatalogClass;
  readers: number | null;
}

// In the catalog's order until a heading is pressed.
const CLASS_COLUMNS: TableColumn<ClassRow>[] = [
  { key: 'class', label: 'class', sortValue: (r) => r.cls.name },
  { key: 'sources', label: 'sources', align: 'right', num: true, sortValue: (r) => r.cls.sources.length },
  // No estimate ("—") sorts last, whichever way.
  {
    key: 'rows', label: 'rows (est.)', align: 'right', num: true, title: 'Estimated from column profiles — not a count',
    sortValue: (r) => (r.cls.rowCount > 0 ? r.cls.rowCount : null),
  },
  { key: 'products', label: 'products', align: 'right', num: true, sortValue: (r) => r.readers },
];

const ClassList: React.FC = () => {
  const schemaProject = useSchemaProject();
  const projectId = schemaProject.state === 'chosen' ? schemaProject.projectId : null;
  const catalogQuery = useQueryCatalog(projectId);
  // Which products read a class is a question about a schema: with no project there is none.
  const refsQuery = useProductReferences({ enabled: !!projectId });
  const refs = refsQuery.data;
  const refsFailed = !refs && refsQuery.error != null && !refsQuery.isFetching;
  const catalog = catalogQuery.data;
  const error = catalogQuery.isFetching ? null : catalogQuery.error;
  // Each project has a schema of its own: the header says whose this one is.
  const projects = useProjectsStore((s) => s.projects);
  const project = projects.find((p) => p.id === projectId);
  const scope = catalog && !catalog.empty
    ? [
        project ? projectShownName(project, projects) : null,
        `schema v${catalog.versionNumber ?? '?'}`,
        `${catalog.classes.length} class${catalog.classes.length === 1 ? '' : 'es'}`,
      ].filter(Boolean).join(' · ')
    : null;
  return (
    <div className="flex flex-col gap-4 p-4 max-w-6xl mx-auto w-full">
      <div className="bg-card border border-border rounded overflow-hidden">
        <CmdHeader
          command="Integrated classes"
          right={scope ? <span data-testid="classes-header-scope">{scope}</span> : undefined}
        />
        <div className="p-4">
          {!catalog ? (
            <CatalogState error={error} onRetry={() => void catalogQuery.refetch()} project={schemaProject} />
          ) : catalog.empty ? (
            <p className="text-[12px] text-muted-foreground" data-testid="classes-empty">
              No schema is promoted yet, so there is no integrated class. Integrate sources and promote a version from{' '}
              <Link to="/alignments" className="text-primary hover:underline">Alignments</Link>.
            </p>
          ) : catalog.classes.length === 0 ? (
            // A promoted schema can hold no class (every source un-enrolled before the promote):
            // "nothing is promoted" would be false (review of C1).
            <p className="text-[12px] text-muted-foreground" data-testid="classes-empty">
              Schema v{catalog.versionNumber ?? '?'} is promoted, but it has no integrated class. Enroll sources, integrate
              them and promote a new version from{' '}
              <Link to="/alignments" className="text-primary hover:underline">Alignments</Link>.
            </p>
          ) : (
            <>
            {refsFailed && (
              <ErrorBanner
                title="Couldn’t read which products use each class"
                testId="classes-refs-error"
                onRetry={() => void refsQuery.refetch()}
              >
                {errorMessage(refsQuery.error, 'the request failed')} — the products column is not read.
              </ErrorBanner>
            )}
            <Table
              caption="The active schema’s integrated classes"
              testId="classes-list"
              className="min-w-[36rem] font-mono"
              columns={CLASS_COLUMNS}
              rows={catalog.classes.map((c) => ({ cls: c, readers: refs ? readersOf(c, refs).length : null }))}
              rowKey={(r) => r.cls.iri}
              getRowTestId={(r) => `classes-row-${r.cls.name}`}
              renderCell={{
                class: ({ cls: c }) => (
                  <Link to={classPath(c.name)} data-row-primary className="text-primary hover:underline">{c.name}</Link>
                ),
                sources: ({ cls: c }) => c.sources.length,
                rows: ({ cls: c }) => <span className="text-muted-foreground">{c.rowCount > 0 ? formatEstimate(c.rowCount) : '—'}</span>,
                products: (r) => <span className="text-muted-foreground">{productsCell(r.readers, refsFailed)}</span>,
              }}
            />
            </>
          )}
        </div>
      </div>
    </div>
  );
};

const TABS = [
  { id: 'overview', label: 'Overview', testId: 'class-tab-overview' },
  { id: 'schema', label: 'Schema', testId: 'class-tab-schema' },
  { id: 'preview', label: 'Preview', testId: 'class-tab-preview' },
  { id: 'used-by', label: 'Used by', testId: 'class-tab-used-by' },
] as const;
type ClassTab = (typeof TABS)[number]['id'];
const TAB_IDS: readonly ClassTab[] = TABS.map((t) => t.id);

/** One property of the class across its sources: its type, and which source column feeds it where. */
interface ClassColumn {
  iri: string;
  name: string;
  sqlType: string | null;
  sources: Array<{ datasetName: string; column: string }>;
}

// In the order its sources name them until a heading is pressed.
const PROPERTY_COLUMNS: TableColumn<ClassColumn>[] = [
  { key: 'name', label: 'property', sortValue: true },
  { key: 'sqlType', label: 'type', sortValue: true },
  // Every source column that feeds it: a list that wraps rather than widening the table.
  { key: 'fedBy', label: 'fed by', wrap: true },
];

function columnsOf(cls: CatalogClass): ClassColumn[] {
  const byIri = new Map<string, ClassColumn>();
  for (const sv of cls.sources) {
    for (const col of sv.columns) {
      const entry = byIri.get(col.global) ?? { iri: col.global, name: col.globalName, sqlType: col.sqlType ?? null, sources: [] };
      entry.sources.push({ datasetName: sv.datasetName ?? sv.datasetId, column: localName(col.source) });
      byIri.set(col.global, entry);
    }
  }
  return [...byIri.values()];
}

/**
 * The join properties with this class on either side, and the class at the other end. The
 * catalog names a join's ends by class local name, as OQL does — not by IRI.
 */
function joinsOf(cls: CatalogClass, catalog: QueryCatalog) {
  return catalog.joinProperties
    .filter((j) => j.leftClass === cls.name || j.rightClass === cls.name)
    .map((j) => ({ ...j, other: j.leftClass === cls.name ? j.rightClass : j.leftClass }));
}

export const ClassPage: React.FC<{ name: string }> = ({ name }) => {
  const schemaProject = useSchemaProject();
  const projectId = schemaProject.state === 'chosen' ? schemaProject.projectId : null;
  const catalogQuery = useQueryCatalog(projectId);
  const catalog = catalogQuery.data;
  const cls = classByName(catalog, name);
  usePageObject(cls?.name ?? null);
  const [tab, setTab] = useObjectTab(TAB_IDS);
  const refsQuery = useProductReferences({ enabled: !!projectId && (tab === 'used-by' || tab === 'overview') });
  const columns = useMemo(() => (cls ? columnsOf(cls) : []), [cls]);
  // The moment the page opened: copy ages are read against it, not a clock read every render.
  const [now] = useState(() => Date.now());
  const [preview, setPreview] = useState<{ status: 'idle' } | { status: 'loading' } | { status: 'ready'; result: QueryRunResult } | { status: 'error'; message: string }>({ status: 'idle' });

  if (!catalog || !cls) {
    const error = catalogQuery.isFetching ? null : catalogQuery.error;
    return (
      <div className="flex flex-col items-center justify-center gap-3 py-16 font-mono text-xs text-muted-foreground" data-testid="class-page-state">
        {!catalog ? (
          <CatalogState error={error} onRetry={() => void catalogQuery.refetch()} project={schemaProject} />
        ) : (
          <>
            <span className="text-sm text-foreground font-semibold">No class “{name}” in the active schema</span>
            <span>
              {catalog.empty ? 'No schema is promoted yet.' : `Schema v${catalog.versionNumber ?? '?'} has no class by that name — it may have been renamed or dropped by a later promote.`}
            </span>
            <Link to="/classes" className="text-primary hover:underline">← all integrated classes</Link>
          </>
        )}
      </div>
    );
  }

  const oql = `SELECT ${oqlName(cls.name)}.* FROM ${oqlName(cls.name)}`;
  const readers = readersOf(cls, refsQuery.data);
  const joins = joinsOf(cls, catalog);

  const runPreview = async () => {
    if (!projectId) return;
    setPreview({ status: 'loading' });
    try {
      const { result } = await api.runOql(projectId, `${oql} LIMIT ${PREVIEW_ROWS}`);
      setPreview({ status: 'ready', result });
    } catch (e: unknown) {
      setPreview({ status: 'error', message: errorMessage(e, 'The preview failed.') });
    }
  };

  const tabs: ObjectTab[] = TABS.map((t) => ({
    ...t,
    badge: t.id === 'used-by' && refsQuery.data ? String(readers.length) : undefined,
    render: () => {
      switch (t.id) {
        case 'overview':
          return (
            <div className="space-y-5 text-[12px]">
              <Facts>
                <Fact label="IRI"><code className="break-all">{cls.iri}</code></Fact>
                <Fact label="Schema">v{catalog.versionNumber ?? '?'} (active)</Fact>
                <Fact label="Rows (est.)">
                  {cls.rowCount > 0
                    ? <>{formatEstimate(cls.rowCount)} <span className="text-muted-foreground">— estimated from its sources’ column profiles, not counted</span></>
                    : <span className="text-muted-foreground">not estimated — no source has a profile</span>}
                </Fact>
                <Fact label="Constraints">
                  {cls.enforcedConstraintCount > 0
                    ? `${cls.enforcedConstraintCount} ${cls.enforcedConstraintCount === 1 ? 'enforced denial constraint filters' : 'enforced denial constraints filter'} its rows`
                    : 'none enforced'}
                </Fact>
              </Facts>
              <section>
                <SectionTitle right={`${cls.sources.length} source${cls.sources.length === 1 ? '' : 's'}`}>What feeds it</SectionTitle>
                <ul className="space-y-2" data-testid="class-sources">
                  {cls.sources.map((sv) => (
                    <li key={sv.datasetId} className="border border-border rounded px-3 py-2">
                      <Link className="text-primary hover:underline font-mono" to={datasetPath(sv.datasetId)}>
                        {sv.datasetName ?? sv.datasetId}
                      </Link>{' '}
                      <span className="text-muted-foreground">
                        · read {accessLabel(sv.access).toLowerCase()}
                        {sv.dualAccess ? ' or from its copy, chosen per query' : ''}
                        {sv.copyRefreshedAt ? ` · ${copyAgeLabel(sv.copyRefreshedAt, now)}` : ''}
                        {` · ${sv.columns.length} propert${sv.columns.length === 1 ? 'y' : 'ies'} mapped`}
                        {sv.rowCount > 0 ? ` · ~${formatCount(sv.rowCount)} rows (est.)` : ''}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
              <section>
                <SectionTitle>Joins</SectionTitle>
                {joins.length === 0 ? (
                  <p className="text-muted-foreground">No join property connects it to another class.</p>
                ) : (
                  <ul className="space-y-1" data-testid="class-joins">
                    {joins.map((j) => (
                      <li key={j.iri}>
                        <span className="font-mono">{j.name}</span> to{' '}
                        <Link className="text-primary hover:underline font-mono" to={classPath(j.other)}>{j.other}</Link>
                        {j.tier && <span className="text-muted-foreground"> — {joinTierNote(j.tier)}</span>}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              <p>
                <Link className="text-primary hover:underline" to={workbenchQueryPath(oql, `Rows of ${cls.name}`, catalog.versionNumber)}>
                  Query it in the workbench
                </Link>{' '}
                <span className="text-muted-foreground">— opens a new tab; nothing you typed is replaced.</span>
              </p>
            </div>
          );
        case 'schema':
          return (
            <Table
              caption="The class’s properties"
              testId="class-columns"
              className="min-w-[36rem] font-mono"
              columns={PROPERTY_COLUMNS}
              rows={columns}
              rowKey={(c) => c.iri}
              renderCell={{
                // The property's IRI on hover, where the name it shortens is.
                name: (c) => <span className="text-foreground" title={c.iri}>{c.name}</span>,
                sqlType: (c) => <span className="text-muted-foreground">{c.sqlType ?? '—'}</span>,
                fedBy: (c) => (
                  <span className="text-muted-foreground">{c.sources.map((s) => `${s.datasetName}.${s.column}`).join(', ')}</span>
                ),
              }}
            />
          );
        case 'preview':
          return (
            <div className="space-y-3 text-[12px]">
              {preview.status === 'idle' ? (
                // An explicit gesture: a class may read live sources, and opening its page must not
                // query them (J6-F19's rule, applied to a class).
                <button type="button" data-testid="class-preview-run" onClick={() => void runPreview()}
                  className="text-[11px] px-2 py-1 border border-border rounded hover:border-primary hover:text-primary">
                  ▶ run preview — queries its sources now (first {PREVIEW_ROWS} rows)
                </button>
              ) : preview.status === 'loading' ? (
                <p role="status" className="text-muted-foreground">Running <code>{oql}</code>…</p>
              ) : preview.status === 'error' ? (
                <div role="alert" className="border border-error/40 bg-error/10 rounded p-3 space-y-2">
                  <div>{preview.message}</div>
                  <button type="button" onClick={() => void runPreview()} className="text-primary hover:underline">Run it again</button>
                </div>
              ) : (
                <>
                  <p className="text-[11px] text-muted-foreground" data-testid="class-preview-scope">
                    {previewScope(preview.result)}
                  </p>
                  <div className="overflow-x-auto" data-testid="class-preview"><ResultTable result={preview.result} /></div>
                </>
              )}
            </div>
          );
        case 'used-by':
          return (
            <div className="space-y-3 text-[12px]" data-testid="class-used-by">
              {refsQuery.error != null && !refsQuery.isFetching ? (
                <ErrorBanner
                  title="Couldn’t read what uses it"
                  onRetry={() => void refsQuery.refetch()}
                >
                  {errorMessage(refsQuery.error, 'the request failed')}
                </ErrorBanner>
              ) : !refsQuery.data ? (
                <p role="status" className="text-muted-foreground">Reading which products use it…</p>
              ) : readers.length === 0 ? (
                <p className="text-muted-foreground">No data product of the projects you can see reads it.</p>
              ) : (
                <ul className="space-y-1" data-testid="class-used-by-products">
                  {readers.map((p) => (
                    <li key={p.productId} className="flex flex-wrap items-center gap-2">
                      <Link to={productPath(p.productId)} className="text-primary hover:underline">{p.name}</Link>
                      <StatusBadge status={p.status} />
                    </li>
                  ))}
                </ul>
              )}
              <p className="text-[11px] text-muted-foreground">
                A product counts when its query names this class; the optimizer may still skip reading it for some queries.
              </p>
            </div>
          );
      }
    },
  }));

  return (
    <div className="flex flex-col gap-4 p-4 max-w-6xl mx-auto w-full flex-grow min-h-0">
      <ObjectPage
        testId="class-page"
        idPrefix="class"
        kind="Integrated class"
        name={cls.name}
        nameTestId="class-page-name"
        icon={<Boxes size={14} className="text-primary" aria-hidden="true" />}
        back={{ label: 'Integrated classes', to: '/classes' }}
        subtitle={<>in the active schema, v{catalog.versionNumber ?? '?'}</>}
        status={
          <span className="font-mono text-[10px] text-muted-foreground">
            {cls.sources.length} source{cls.sources.length === 1 ? '' : 's'} · {columns.length} propert{columns.length === 1 ? 'y' : 'ies'}
          </span>
        }
        actions={
          <Link to={workbenchQueryPath(oql, `Rows of ${cls.name}`, catalog.versionNumber)} data-testid="class-open-workbench"
            className="inline-flex items-center gap-1.5 rounded border border-border px-3 py-1 font-mono text-[10px] uppercase tracking-wider text-muted-foreground hover:text-foreground">
            Query in workbench
          </Link>
        }
        tabs={tabs}
        activeTab={tab}
        onSelectTab={(id) => setTab(id)}
      />
    </div>
  );
};
