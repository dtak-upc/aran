import React, { useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, Database, Layers, RefreshCw } from 'lucide-react';
import type { Dataset } from '@/services/types';
import { SchemaGraphCanvas } from '@/components/SchemaGraphCanvas';
import type { SchemaGraphInstance } from '@/lib/schema-graph';
import { capGraph, GRAPH_NODE_CAP } from '@/lib/graphCap';
import { filterSchemaRows, schemaNodeSublabel, schemaTree } from '@/lib/schemaTree';
import { DatasetPickHint, type DatasetPickState } from './DatasetPickHint';
import { SchemaGraphLegend } from './SchemaGraphLegend';
import { SchemaNodeList } from './SchemaNodeList';
import type { GraphData, SchemaNode } from './types';
import { useReadOnly } from '@/hooks/useProjectPermissions';

/**
 * One side of the Align stage's pair (UI audit J4-F3, J4-F15, J4-F20): which dataset, whether it
 * is in this model, and its schema as a graph or as a list — two views of one selection.
 *
 * - **Choosing a dataset only browses it** (J4-F15). Picking the live `orders` table to look at it
 *   used to enrol it, so every rebuild profiled production; enrolment is now the explicit "Enroll in
 *   model" here (or the Enroll stage), or happens when an alignment is added that needs it — and the
 *   page says so when it does.
 * - **List and graph are twins** (J4-P2): the list holds every element with a search, keyboard and
 *   screen-reader reach; the graph draws the structure, capped above {@link GRAPH_NODE_CAP} nodes
 *   with the count of what it left out (J4-F20). A wide schema opens on the list.
 * - **The search centres the graph** on the first match (J4-F20) and filters the list.
 */
type SchemaView = 'graph' | 'list';

interface SchemaSidePanelProps {
  /** The dataset select's id — the guided tour's anchor, written literally by the caller. */
  id: string;
  side: 'left' | 'right';
  /** "A" or "B". */
  letter: string;
  datasets: Array<Dataset & { repoName: string }>;
  datasetId: string | null;
  /** The other side's dataset — a dataset cannot be aligned with itself. */
  otherDatasetId: string | null;
  disabled: boolean;
  onDatasetChange: (datasetId: string) => void;
  datasetName: (id: string) => string;
  pickState: DatasetPickState;

  enrolled: boolean;
  /**
   * Why `enrolled` cannot be trusted yet: the model is still being read, or its read failed. Null
   * once it was read. While set, the panel says so instead of "not in this model" (review 2 of C2).
   */
  enrolmentUnknown: 'checking' | 'failed' | null;
  enrolling: boolean;
  enrolError: string | null;
  onEnrol: () => void;

  graph: GraphData | null;
  loading: boolean;
  bootstrapping: boolean;
  error: string | null;
  onRetry: () => void;
  onReadSchema: () => void;

  selectedNode: SchemaNode | null;
  onSelect: (node: SchemaNode | null) => void;
}

export const SchemaSidePanel: React.FC<SchemaSidePanelProps> = ({
  id, side, letter, datasets, datasetId, otherDatasetId, disabled, onDatasetChange, datasetName, pickState,
  enrolled, enrolmentUnknown, enrolling, enrolError, onEnrol,
  graph, loading, bootstrapping, error, onRetry, onReadSchema,
  selectedNode, onSelect,
}) => {
  const readOnly = useReadOnly();
  const rows = useMemo(() => schemaTree(graph), [graph]);
  const wide = (graph?.nodes.length ?? 0) > GRAPH_NODE_CAP;
  // null = not chosen by the person yet: a wide schema opens on its list.
  const [chosenView, setChosenView] = useState<SchemaView | null>(null);
  const view: SchemaView = chosenView ?? (wide ? 'list' : 'graph');
  const [search, setSearch] = useState('');
  const [showAll, setShowAll] = useState(false);
  const graphRef = useRef<SchemaGraphInstance | null>(null);
  const shownRows = useMemo(() => filterSchemaRows(rows, search), [rows, search]);
  const drawn = useMemo(() => (graph ? capGraph(graph, showAll) : null), [graph, showAll]);
  const kinds = useMemo(() => new Set((drawn?.graph.nodes ?? []).map((n) => n.type)), [drawn]);
  const accent = side === 'left' ? 'text-primary' : 'text-accent';
  const name = datasetId ? datasetName(datasetId) : '';
  const nodeSublabel = useMemo(() => schemaNodeSublabel(rows, name), [rows, name]);

  /** Enter in the search box chooses the first match and, on the graph, brings it into view. */
  const chooseFirstMatch = () => {
    const first = shownRows.find((r) => r.kind !== 'class') ?? shownRows[0];
    if (!first) return;
    onSelect(first.node);
    if (view === 'graph') graphRef.current?.centerOn(first.node.id);
  };

  return (
    <div className="flex flex-col rounded-md border border-border bg-card overflow-hidden h-[440px] min-h-0">
      <div className="p-3 border-b border-border/60 bg-muted/30 flex flex-wrap items-center gap-2 shrink-0">
        <span aria-hidden="true" className={`font-mono text-[10px] font-bold uppercase shrink-0 ${accent}`}>
          Dataset {letter}:
        </span>
        <select
          id={id}
          data-testid={`align-${side}-select`}
          aria-label={`Dataset ${letter}`}
          value={datasetId ?? ''}
          onChange={(e) => onDatasetChange(e.target.value)}
          disabled={disabled}
          className="h-8 px-2 flex-1 min-w-[140px] rounded-md border border-border bg-muted/20 font-mono text-[11.5px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary truncate cursor-pointer disabled:cursor-not-allowed"
        >
          <option value="">-- select {side} dataset --</option>
          {datasets.map((d) => (
            <option key={d.id} value={d.id} disabled={d.id === otherDatasetId}>
              {d.name} ({d.repoName})
            </option>
          ))}
        </select>
        {datasetId && !enrolmentUnknown && (enrolled ? (
          <span
            data-testid={`align-${side}-enrolled`}
            className="font-mono text-[10px] text-success shrink-0 bg-success/10 border border-success/30 px-2 py-0.5 rounded flex items-center gap-1"
            title="Enrolled: every rebuild compiles this dataset"
          >
            <Check size={10} aria-hidden="true" /> in this model
          </span>
        ) : (
          <button
            type="button"
            data-testid={`align-${side}-enrol`}
            onClick={onEnrol}
            disabled={enrolling}
            aria-describedby={`align-${side}-enrol-note`}
            {...readOnly.props}
            className="h-7 px-2.5 rounded border border-primary/40 bg-primary/10 text-primary font-mono text-[10px] font-semibold hover:bg-primary/20 disabled:opacity-50 disabled:cursor-wait focus:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {enrolling ? 'Enrolling…' : 'Enroll in model'}
          </button>
        ))}
      </div>
      {datasetId && enrolmentUnknown && (
        <p data-testid={`align-${side}-enrolment-unknown`}
          className={`px-3 py-1.5 text-[10.5px] border-b border-border/40 bg-muted/10 ${enrolmentUnknown === 'failed' ? 'text-warning' : 'text-muted-foreground'}`}>
          {enrolmentUnknown === 'checking'
            ? `Checking whether ${name} is in this model…`
            : `Enrollment unknown — the model could not be read, so whether ${name} is in it cannot be said.`}
        </p>
      )}
      {datasetId && !enrolled && !enrolmentUnknown && (
        <p id={`align-${side}-enrol-note`} className="px-3 py-1.5 text-[10.5px] text-muted-foreground border-b border-border/40 bg-muted/10">
          Browsing only — {name} is not in this model, so a rebuild does not read it. Enroll it to compile it; adding
          an alignment that uses it enrolls it too.
        </p>
      )}
      {enrolError && (
        <p role="alert" data-testid={`align-${side}-enrol-error`} className="px-3 py-1.5 text-[10.5px] text-error border-b border-error/30 bg-error/5">
          {enrolError}
        </p>
      )}

      {graph && !loading && !bootstrapping && !error && (
        <div className="px-3 py-2 border-b border-border/40 flex flex-wrap items-center gap-2 shrink-0">
          <div role="group" aria-label={`Show dataset ${letter} as`} className="inline-flex rounded border border-border overflow-hidden">
            {(['graph', 'list'] as const).map((v) => (
              <button
                key={v}
                type="button"
                data-testid={`align-${side}-view-${v}`}
                aria-pressed={view === v}
                onClick={() => setChosenView(v)}
                className={`h-7 px-2.5 font-mono text-[10px] uppercase tracking-wider ${view === v ? 'bg-primary/15 text-primary font-bold' : 'text-muted-foreground hover:bg-muted/40'} focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset`}
              >
                {v}
              </button>
            ))}
          </div>
          <input
            type="search"
            data-testid={`align-${side}-search`}
            aria-label={`Find an element of dataset ${letter}`}
            placeholder={view === 'graph' ? 'Find and centre…' : 'Filter elements…'}
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); chooseFirstMatch(); } }}
            className="h-7 flex-1 min-w-[120px] px-2 rounded border border-border bg-muted/20 font-mono text-[11px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary"
          />
          <span className="font-mono text-[10px] text-muted-foreground shrink-0">{graph.nodes.length} nodes</span>
        </div>
      )}

      <div
        data-testid={`align-${side}-pane`}
        className="flex-grow relative bg-[radial-gradient(circle_at_1px_1px,var(--border)_1px,transparent_0)] bg-[length:20px_20px] overflow-hidden flex flex-col items-center justify-center min-h-0"
      >
        {!datasetId ? (
          <div className="p-6 text-center max-w-sm flex flex-col items-center gap-2">
            <Database size={24} className="text-muted-foreground opacity-30" aria-hidden="true" />
            <div className="font-mono text-xs font-semibold text-muted-foreground">No {side} dataset selected</div>
            <DatasetPickHint state={pickState} />
          </div>
        ) : loading ? (
          <div role="status" className="flex flex-col items-center gap-2 font-mono text-xs text-muted-foreground">
            <RefreshCw size={18} className="animate-spin text-primary" aria-hidden="true" />
            <span>Loading source schema…</span>
          </div>
        ) : bootstrapping ? (
          <div role="status" className="flex flex-col items-center gap-2 font-mono text-xs text-muted-foreground">
            <RefreshCw size={18} className="animate-spin text-success" aria-hidden="true" />
            <span>Reading the schema from the source…</span>
          </div>
        ) : error ? (
          <div className="p-6 text-center max-w-sm flex flex-col items-center gap-3">
            <AlertCircle size={24} className="text-error" aria-hidden="true" />
            <div className="font-mono text-xs text-foreground font-semibold">The schema could not be read</div>
            <div role="alert" className="text-[10px] text-muted-foreground font-mono bg-error/5 border border-error/20 p-2 rounded max-h-[80px] overflow-y-auto">
              {error}
            </div>
            {/* J4-F23: a load that failed is retried as a load, never answered by re-bootstrapping. */}
            <button
              type="button"
              onClick={onRetry}
              className="h-8 px-4 rounded border border-border hover:border-primary hover:text-primary font-mono text-[10px] uppercase font-bold tracking-wider transition-colors cursor-pointer"
            >
              Retry reading the schema
            </button>
          </div>
        ) : !graph ? (
          <div className="p-6 text-center max-w-sm flex flex-col items-center gap-3">
            <Layers size={24} className="text-warning opacity-60" aria-hidden="true" />
            <div className="font-mono text-xs text-foreground font-semibold">Schema not read yet</div>
            <div className="text-[10.5px] text-muted-foreground font-mono mb-1">
              This dataset’s schema has not been read yet. Read it from the source to align it.
            </div>
            <button
              type="button"
              onClick={onReadSchema}
              {...readOnly.props}
              className="h-8 px-4 rounded border border-success/40 bg-success/10 hover:bg-success/20 text-success font-mono text-[10px] uppercase font-bold tracking-widest transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              Read schema from source
            </button>
          </div>
        ) : view === 'list' ? (
          <SchemaNodeList
            side={side}
            rows={shownRows}
            totalCount={rows.length}
            selectedId={selectedNode?.id ?? null}
            onSelect={(n) => onSelect(n)}
            label={`Elements of dataset ${letter}, ${name}`}
          />
        ) : (
          <div data-testid={`align-${side}-graph`} className="w-full h-full flex flex-col min-h-0">
            {drawn && drawn.hidden > 0 && (
              <div data-testid={`align-${side}-graph-capped`} className="px-3 py-1.5 text-[10.5px] font-mono text-muted-foreground bg-card/90 border-b border-border/50 flex flex-wrap items-center gap-2">
                <span>
                  Drawing classes and relationships — {drawn.hidden} propert{drawn.hidden === 1 ? 'y' : 'ies'} not drawn.
                  The list has every element.
                </span>
                <button type="button" onClick={() => setShowAll(true)} className="underline hover:text-primary">
                  Draw all {graph.nodes.length}
                </button>
              </div>
            )}
            <div className="flex-1 min-h-0">
              <SchemaGraphCanvas
                graphData={drawn?.graph ?? graph}
                selectedNode={selectedNode}
                onNodeSelect={onSelect}
                instanceRef={graphRef}
                ariaLabel={`Schema of dataset ${letter}, ${name}`}
                nodeSublabel={nodeSublabel}
              />
            </div>
            <div className="px-3 py-1 border-t border-border/50 bg-card/80">
              <SchemaGraphLegend kinds={kinds} testId={`align-${side}-legend`} />
            </div>
          </div>
        )}
      </div>

      <div className="h-10 px-3.5 bg-muted/20 border-t border-border/60 flex items-center justify-between gap-2 shrink-0 font-mono text-[11px]">
        <span className="text-muted-foreground shrink-0">Selected element:</span>
        {selectedNode ? (
          <div data-testid={`align-${side}-selected`} className="flex items-center gap-2 min-w-0">
            <span className="text-foreground font-semibold truncate select-text" title={selectedNode.iri}>
              {selectedNode.label || selectedNode.id}
            </span>
            <span className="text-[9px] font-bold bg-muted px-1.5 py-0.5 rounded text-muted-foreground uppercase shrink-0">
              {selectedNode.type === 'datatype' ? 'property' : selectedNode.type === 'object' ? 'relationship' : selectedNode.type}
            </span>
          </div>
        ) : (
          <span className="text-muted-foreground italic truncate">Pick one in the list or the graph</span>
        )}
      </div>
    </div>
  );
};
