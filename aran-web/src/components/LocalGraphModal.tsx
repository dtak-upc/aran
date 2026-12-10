import React from 'react';
import { Network, Loader2, RotateCcw, ZoomIn, ZoomOut, Maximize2, X } from 'lucide-react';
import { SchemaGraphCanvas } from '@/components/SchemaGraphCanvas';
import type { GraphNode, GraphEdge, Dataset } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';
import type { SchemaGraphInstance } from '@/lib/schema-graph';
import { Dialog } from '@/components/ui/Dialog';
import { ReadOnlyNote } from '@/components/ReadOnlyNote';
import { readOnlyProps } from '@/lib/projectAccess';

import { Chip } from '@/components/ui/Chip';
/**
 * Full-screen viewer for a dataset's local source graph (G_S): D3 canvas,
 * node inspector, legend, zoom controls, and re-bootstrap. Extracted from
 * DatasetsListView; all state stays with the parent.
 *
 * On the one Dialog (UI audit J8-F20): it was a role="button" backdrop at its own z-index, which a
 * screen reader read as one huge button, with no Escape and no focus moved in or back.
 */
interface LocalGraphModalProps {
  dataset: Dataset;
  graphData: { nodes: GraphNode[]; edges: GraphEdge[]; tripleCount: number } | null;
  selectedNode: GraphNode | null;
  onNodeSelect: (node: GraphNode | null) => void;
  instanceRef: React.MutableRefObject<SchemaGraphInstance | null>;
  graphLoading: boolean;
  bootstrapLoading: boolean;
  onReBootstrap: () => void;
  onClose: () => void;
  isDark: boolean;
  /**
   * Why the caller reads this dataset's project and may not change it. Viewing the graph is a
   * read; re-reading the source schema starts a bootstrap, which changes the project.
   */
  readOnlyReason?: string | null;
}

const LOCAL_GRAPH_READ_ONLY_NOTE = 'local-graph-read-only';

export const LocalGraphModal: React.FC<LocalGraphModalProps> = ({
  dataset, graphData, selectedNode, onNodeSelect, instanceRef,
  graphLoading, bootstrapLoading, onReBootstrap, onClose, isDark, readOnlyReason = null,
}) => (
  <Dialog
    open
    onClose={onClose}
    label={`Local source graph — ${datasetShownName(dataset)}`}
    maxWidth="max-w-7xl"
    testId="local-graph"
    className={`h-[90vh] flex flex-col ${isDark ? 'border-primary/30' : ''}`}
  >
      <div className={`flex items-center justify-between border-b px-5 py-3 shrink-0 ${
        isDark ? 'border-primary/20 bg-primary/5' : 'border-border bg-muted/25'
      }`}>
        <div className="flex items-center gap-3">
          <Network size={16} className="text-primary" />
          <div>
            <h2 className={`font-mono text-xs uppercase tracking-widest font-semibold ${
              isDark ? 'text-primary' : 'text-foreground'
            }`}>
              local source graph — {datasetShownName(dataset)}
            </h2>
            {graphData && (
              <p className="font-mono text-[10px] text-muted-foreground mt-0.5">
                {graphData.tripleCount} triples · {graphData.nodes.length} nodes · {graphData.edges.length} edges
              </p>
            )}
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="local-graph-rebootstrap"
            title="Re-read the source's schema; anything that would break an existing alignment is shown for review before it is applied"
            disabled={!!bootstrapLoading}
            {...readOnlyProps(readOnlyReason, LOCAL_GRAPH_READ_ONLY_NOTE)}
            onClick={onReBootstrap}
            className={`flex items-center gap-1.5 px-3 py-1.5 rounded font-mono text-[10px] uppercase tracking-wider transition-colors disabled:opacity-40 border ${
              isDark
                ? 'border-primary/30 bg-primary/10 text-primary hover:bg-primary/20'
                : 'border-border bg-primary/5 text-primary hover:bg-primary/10'
            }`}
          >
            {bootstrapLoading ? <Loader2 size={11} className="animate-spin" /> : <RotateCcw size={11} />}
            Re-read source schema
          </button>
          <button
            type="button"
            aria-label="Zoom in"
            onClick={() => instanceRef.current?.zoomBy(1.3)}
            className="p-1.5 rounded border border-border/50 bg-muted/10 text-muted-foreground hover:text-foreground transition-colors"
            title="Zoom in"
          ><ZoomIn size={12} /></button>
          <button
            type="button"
            aria-label="Zoom out"
            onClick={() => instanceRef.current?.zoomBy(0.75)}
            className="p-1.5 rounded border border-border/50 bg-muted/10 text-muted-foreground hover:text-foreground transition-colors"
            title="Zoom out"
          ><ZoomOut size={12} /></button>
          <button
            type="button"
            aria-label="Fit to viewport"
            onClick={() => instanceRef.current?.fit()}
            className="p-1.5 rounded border border-border/50 bg-muted/10 text-muted-foreground hover:text-foreground transition-colors"
            title="Fit to viewport (also: dbl-click canvas)"
          ><Maximize2 size={12} /></button>
          <button
            type="button"
            data-testid="local-graph-close"
            aria-label="Close the local graph"
            onClick={onClose}
            className="text-muted-foreground hover:text-foreground transition-colors ml-1"
          ><X size={16} /></button>
        </div>
      </div>

      <ReadOnlyNote id={LOCAL_GRAPH_READ_ONLY_NOTE} reason={readOnlyReason} className="mx-5 mt-3 shrink-0" />
      <div className="flex flex-1 min-h-0 overflow-hidden">
        <div className="flex-1 relative min-h-0">
          {(graphLoading || bootstrapLoading) && (
            <div className={`absolute inset-0 flex flex-col items-center justify-center gap-3 z-10 ${
              isDark ? 'bg-[#0F0F16]' : 'bg-card'
            }`}>
              <Network size={32} className="animate-pulse text-primary" />
              <span className="font-mono text-xs text-muted-foreground">
                {bootstrapLoading ? 'bootstrapping…' : 'loading graph…'}
              </span>
            </div>
          )}
          {graphData && graphData.nodes.length === 0 && !graphLoading && (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3">
              <Network size={32} className="text-muted-foreground opacity-40" aria-hidden="true" />
              <span className="font-mono text-xs text-muted-foreground">Graph is empty — no schema extracted.</span>
            </div>
          )}
          <SchemaGraphCanvas
            graphData={graphData}
            onNodeSelect={onNodeSelect}
            instanceRef={instanceRef}
          />
        </div>

        <div className={`w-72 shrink-0 border-l flex flex-col overflow-hidden ${
          isDark ? 'border-primary/15 bg-[#0F0F16]' : 'border-border bg-card'
        }`}>
          <div className={`px-4 py-3 border-b font-mono text-[10px] uppercase tracking-widest text-muted-foreground shrink-0 ${
            isDark ? 'border-border/30 bg-muted/5' : 'border-border bg-muted/10'
          }`}>
            Node Inspector</div>
          {selectedNode ? (
            <div className="flex-1 overflow-y-auto p-4 space-y-4 font-mono text-xs">
              <div className="flex items-center justify-between">
                <span className="text-muted-foreground uppercase text-[10px]">Type</span>
                <Chip tone={
                  selectedNode.type === 'class' ? 'primary'
                    : selectedNode.type === 'integrated' ? 'success'
                    : selectedNode.type === 'object' ? 'info'
                    : selectedNode.type === 'xsd' ? 'warning'
                    : 'neutral'
                }>
                  {selectedNode.type}
                </Chip>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] uppercase text-muted-foreground">Local Name</div>
                <div className="text-foreground font-bold text-sm bg-muted/20 px-2.5 py-1.5 rounded border border-border/40">
                  {selectedNode.id}
                </div>
              </div>
              <div className="space-y-1">
                <div className="text-[10px] uppercase text-muted-foreground">Full IRI</div>
                <div className="text-foreground/70 text-[10px] bg-muted/10 px-2.5 py-2 rounded border border-border/30 break-all">
                  {selectedNode.iri}
                </div>
              </div>
              <div className="text-[10px] text-muted-foreground pt-2 border-t border-border/20">
                Right-click a node to release its pinned position.<br />
                Double-click canvas to re-fit.
              </div>
            </div>
          ) : (
            <div className="flex-1 flex flex-col items-center justify-center gap-2 text-center px-4">
              <Network size={28} className="text-muted-foreground opacity-25" aria-hidden="true" />
              <p className="font-mono text-[11px] text-muted-foreground">
                Click a node to inspect its IRI and type.
              </p>
            </div>
          )}

          <div className="p-4 border-t border-border/30 space-y-2 shrink-0">
            <div className="font-mono text-[10px] uppercase text-muted-foreground mb-2">Legend</div>
            {[
              { color: isDark ? '#9C8CF8' : '#5C49C4', label: 'Source Class' },
              { color: isDark ? '#D67BF0' : '#9032AE', label: 'Datatype Property' },
              { color: isDark ? '#5E9CE8' : '#2A5FB8', label: 'Object Property' },
              { color: isDark ? '#F08E5E' : '#B8551E', label: 'XSD Scalar' },
              { color: isDark ? '#3DCEA0' : '#1F8A5B', label: 'Integrated' },
            ].map(({ color, label }) => (
              <div key={label} className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
                <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: color }} />
                {label}
              </div>
            ))}
          </div>
        </div>
      </div>
  </Dialog>
);
