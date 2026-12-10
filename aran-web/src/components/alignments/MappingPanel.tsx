import React, { useEffect, useRef } from 'react';
import { CheckCircle, Info, Trash2 } from 'lucide-react';
import { CmdHeader } from '@/components/CmdHeader';
import { CONCEPTS } from '@/lib/concepts';
import type { CubeEvidenceEdge, ModelMapping } from '@/services/types';
import { localName, SOURCE_NS } from '@/lib/iri';
import { joinRelationshipOf } from '@/lib/joinDiscovery';
import { Time } from '@/components/ui/Time';
import { Table, type TableColumn } from '@/components/ui/Table';
import {
  addedBy, alignmentStanding, joinTier, TIER_DETAIL, TIER_LABEL, type AlignmentStandingKey, type StandingContext,
} from '@/lib/alignmentStanding';
import { useReadOnly } from '@/hooks/useProjectPermissions';

interface MappingPanelProps {
  acceptedMappings: ModelMapping[];
  onDelete: (mappingId: string) => void;
  /** Accepted rows the last compile failure named (J4-F6): flagged so they can be found and fixed. */
  flaggedIds?: Set<string>;
  /** The ACTIVE version, the model's baseline and its pending draft — what "live" is measured against. */
  standing?: StandingContext;
  /** The ACTIVE catalog's join edges with their trust tiers (J4-F17); null while loading. */
  joinEdges?: CubeEvidenceEdge[] | null;
  /** Why the tiers could not be read — said, never shown as "no tiers". */
  joinEdgesError?: string | null;
  /** Who is looking, so a row they added says "by you" (J4-F14's author and date). */
  currentUserId?: string | null;
  /** A member's display name by user id, to name who added a row. */
  memberName?: (userId: string) => string | undefined;
  /** The alignment a link opened the stage on (`?mapping=`): marked, scrolled to and focused once. */
  focusedMappingId?: string | null;
}

const STANDING_STYLE: Record<AlignmentStandingKey, string> = {
  live: 'bg-success/10 text-success border-success/30',
  draft: 'bg-primary/10 text-primary border-primary/30',
  pending: 'bg-muted text-muted-foreground border-border',
  deferred: 'bg-warning/10 text-warning border-warning/30',
  stale: 'bg-warning/10 text-warning border-warning/30',
};

const pairName = (m: ModelMapping) => `${localName(m.sourceIri)} ↔ ${localName(m.targetIri)}`;

/** The name a row is listed and sorted under: a join's own name, not its packed label. */
const conceptName = (m: ModelMapping) => (m.kind === 'join' ? joinRelationshipOf(m.label ?? '').name : m.label ?? '');

const COLUMNS: TableColumn<ModelMapping>[] = [
  { key: 'a', label: 'Source Element A', sortValue: (m) => localName(m.sourceIri) },
  { key: 'b', label: 'Source Element B', sortValue: (m) => localName(m.targetIri) },
  { key: 'concept', label: 'Integrated concept', sortValue: conceptName },
  { key: 'type', label: 'Type', sortValue: (m) => m.kind },
  { key: 'status', label: 'Status' },
  { key: 'added', label: 'Added', sortValue: (m) => m.createdAt },
  { key: 'actions', label: '', srLabel: 'Actions', width: '50px', sticky: 'right' },
];

/**
 * A source column's IRI is its class's IRI plus one segment: the class it belongs to, under a
 * property or join alignment's column, so two `title` columns of one dataset's two classes read
 * apart. Only a source IRI is built that way: an integrated property's would name its namespace.
 */
const ColumnClass: React.FC<{ mapping: ModelMapping; iri: string }> = ({ mapping, iri }) =>
  mapping.kind === 'class' || !iri.startsWith(SOURCE_NS) ? null : (
    <div className="truncate text-[9.5px] text-muted-foreground">in {localName(iri.slice(0, iri.lastIndexOf('/')))}</div>
  );

/** The accepted alignments, read straight from the project's integration model. The suggestion
 *  queue is the Review stage's (`ReviewStage`, UI Tier C2): this table is what has been decided. */
export const MappingPanel: React.FC<MappingPanelProps> = ({
  acceptedMappings,
  onDelete,
  flaggedIds,
  standing = {},
  joinEdges = null,
  joinEdgesError = null,
  currentUserId = null,
  memberName,
  focusedMappingId = null,
}) => {
  const readOnly = useReadOnly();
  const hasJoins = acceptedMappings.some((m) => m.kind === 'join');
  const tableBox = useRef<HTMLDivElement>(null);
  // Once per id: a re-read of the model re-renders the rows, and must not take the person's focus
  // back from wherever they moved it. An id not listed yet (the model still loading) waits for it.
  const focusedOnce = useRef<string | null>(null);
  useEffect(() => {
    if (!focusedMappingId || focusedOnce.current === focusedMappingId) return;
    const target = tableBox.current?.querySelector<HTMLElement>('[data-focus-target]');
    if (!target) return;
    focusedOnce.current = focusedMappingId;
    target.closest('tr')?.scrollIntoView?.({ block: 'center' });
    target.focus({ preventScroll: true });
  }, [focusedMappingId, acceptedMappings]);
  return (
    <div className="flex flex-col rounded-md border border-border bg-card overflow-hidden min-h-[160px]">
      <CmdHeader
        command="Accepted alignments"
        info={CONCEPTS.alignment}
        right={
          <span className="text-[10px] text-muted-foreground">
            {acceptedMappings.length} accepted
          </span>
        }
      />

      {/* The 420 px bound is the panel's; the Table's own box takes what the lines above it leave
          and scrolls both ways, so its headings stay put and its sideways scrollbar is on screen. */}
      <div ref={tableBox} className="flex-1 flex flex-col min-h-0 max-h-[420px]">
        {/* ── Accepted section ─────────────────────────────────────────── */}
        <div className="shrink-0 px-3 pt-2.5 pb-1 flex items-center gap-1.5 text-[10px] font-mono font-bold uppercase tracking-wider text-success">
          <CheckCircle size={11} /> Accepted ({acceptedMappings.length})
        </div>
        {hasJoins && (
          <p className="shrink-0 px-3 pb-1.5 text-[11px] text-muted-foreground leading-relaxed">
            An accepted join is a hypothesis, not a uniqueness guarantee: unless its source declares the
            key, a row can match several rows on the other side, and per-key aggregates over it can
            double-count.
            {joinEdgesError && (
              <span className="text-warning"> Trust tiers could not be read ({joinEdgesError}).</span>
            )}
          </p>
        )}
        {acceptedMappings.length === 0 ? (
          <div className="px-4 py-4 text-center font-mono text-[11px] text-muted-foreground italic flex flex-col items-center gap-1.5">
            <Info size={13} className="text-muted-foreground opacity-30" />
            <span>No accepted alignments yet.</span>
            <span className="text-[10px] text-muted-foreground font-sans not-italic">Pick an element on each side above and add it, or accept a suggestion in Review.</span>
          </div>
        ) : (
          <Table
            caption="Accepted alignments"
            className="font-mono"
            scrollBoxClassName="min-h-0 flex-1"
            stickyHeader
            columns={COLUMNS}
            rows={acceptedMappings}
            rowKey={(m) => m.id}
            getRowTestId={(m) => `align-mapping-${m.id}`}
            // The pinned delete cell paints the card over the row's tint so nothing scrolls through
            // it; the same tint laid over that fill carries a flagged row's colour to its end.
            getRowAttributes={(m) => ({
              ...(flaggedIds?.has(m.id)
                ? {
                    'data-flagged': true,
                    className: 'bg-warning/10 border-l-2 border-l-warning [&>td:last-child]:bg-linear-to-r [&>td:last-child]:from-warning/10 [&>td:last-child]:to-warning/10',
                  }
                : {}),
              ...(m.id === focusedMappingId ? { 'data-focused': true } : {}),
            })}
            renderCell={{
              // One 150 px block holds the name and a flagged row's note, so the note wraps inside it.
              // The row a link opened takes focus here: a row is not focusable, and its one control
              // deletes the alignment, which Enter must not do on arrival.
              a: (m) => (
                <div
                  className={`max-w-[150px] ${m.id === focusedMappingId ? 'rounded outline outline-2 outline-primary outline-offset-2' : ''}`}
                  {...(m.id === focusedMappingId ? { tabIndex: -1, 'data-focus-target': '' } : {})}
                >
                  <div className="truncate text-primary" title={m.sourceIri}>{localName(m.sourceIri)}</div>
                  <ColumnClass mapping={m} iri={m.sourceIri} />
                  {flaggedIds?.has(m.id) && (
                    <div className="text-[9.5px] text-warning font-sans whitespace-normal">Named in the last compile error</div>
                  )}
                  {m.id === focusedMappingId && (
                    <div className="text-[9.5px] text-primary font-sans whitespace-normal">Opened from the error</div>
                  )}
                </div>
              ),
              b: (m) => (
                <div className="max-w-[150px]">
                  <div className="truncate text-accent" title={m.targetIri}>{localName(m.targetIri)}</div>
                  <ColumnClass mapping={m} iri={m.targetIri} />
                </div>
              ),
              concept: (m) => {
                const label = m.label ?? '';
                if (m.kind !== 'join') {
                  return <div className="max-w-[220px] truncate font-bold text-foreground">{label}</div>;
                }
                // Always the name OQL uses — a discovery-accepted join carries a bare label
                // and its relationship is minted as <label>_join (JoinLabel.propertyName),
                // which the user otherwise had to guess (J3-F14); a typed name is shown as
                // the server mints it (Names.iriFragment), `has author` as `has_author`.
                const { name, relationship, direction } = joinRelationshipOf(label);
                const dirSign = direction === 'backward' ? '←' : '→';
                return (
                  <div className="max-w-[220px] truncate font-bold text-foreground">
                    <div className="flex flex-col gap-0.5 font-mono text-[10px]">
                      <span className="font-semibold text-foreground truncate">{name}</span>
                      <span className="text-[8.5px] text-muted-foreground font-normal">
                        queried as <code className="text-foreground font-bold bg-muted/40 px-1 py-0.2 rounded">-[{relationship}]-&gt;</code> ({dirSign})
                      </span>
                    </div>
                  </div>
                );
              },
              type: (m) => {
                // A join is at least a hypothesis; the catalog can only raise it, and only while
                // live. Until the evidence has loaded nothing is claimed: a declared-key join must
                // not flash "hypothesis" first.
                const tierLoading = m.kind === 'join' && !joinEdgesError && joinEdges === null;
                const tier = m.kind === 'join' && !joinEdgesError && joinEdges !== null
                  ? joinTier(m, joinEdges) ?? 'HYPOTHESIS'
                  : null;
                return (
                  <>
                    <span className={`text-[9px] uppercase font-bold tracking-wider px-1.5 py-0.5 rounded ${
                      m.kind === 'class' ? 'bg-primary/10 text-primary border border-primary/20' :
                      m.kind === 'datatype' ? 'bg-accent/10 text-accent border border-accent/20' :
                      'bg-success/10 text-success border border-success/20'
                    }`}>
                      {m.kind}
                    </span>
                    {tier && (
                      <span
                        data-testid={`align-tier-${m.id}`}
                        title={TIER_DETAIL[tier]}
                        className={`ml-1.5 text-[9px] font-bold tracking-wider px-1.5 py-0.5 rounded border ${
                          tier === 'HYPOTHESIS'
                            ? 'bg-warning/10 text-warning border-warning/30'
                            : 'bg-success/10 text-success border-success/30'
                        }`}
                      >
                        {TIER_LABEL[tier]}
                        <span className="sr-only">: {TIER_DETAIL[tier]}</span>
                      </span>
                    )}
                    {tierLoading && (
                      <span
                        data-testid={`align-tier-loading-${m.id}`}
                        title="Reading this join's trust tier from the active schema…"
                        className="ml-1.5 text-[9px] font-bold tracking-wider px-1.5 py-0.5 rounded border bg-muted text-muted-foreground border-border"
                      >
                        tier…
                        <span className="sr-only">: reading this join&apos;s trust tier from the active schema</span>
                      </span>
                    )}
                  </>
                );
              },
              status: (m) => {
                const standingOf = alignmentStanding(m, standing);
                return (
                  <span
                    data-testid={`align-state-${m.id}`}
                    data-state={standingOf.key}
                    title={standingOf.detail}
                    className={`text-[9px] font-bold tracking-wider px-1.5 py-0.5 rounded border whitespace-nowrap ${STANDING_STYLE[standingOf.key]}`}
                  >
                    {standingOf.label}
                    <span className="sr-only">: {standingOf.detail}</span>
                  </span>
                );
              },
              added: (m) => (
                <div className="text-[10px] text-muted-foreground" data-testid={`align-added-${m.id}`}>
                  <Time at={m.createdAt} />
                  {addedBy(m.author, currentUserId, memberName) && (
                    <span className="block">{addedBy(m.author, currentUserId, memberName)}</span>
                  )}
                  {/* The reviewer's reason (J4-F26), kept on the row by Review's decision. */}
                  {m.comment && (
                    <span className="block max-w-[200px] whitespace-normal font-sans text-foreground/80"
                      data-testid={`align-comment-${m.id}`}>
                      <span className="sr-only">Reason: </span><q>{m.comment}</q>
                    </span>
                  )}
                </div>
              ),
              actions: (m) => (
                <div className="text-center">
                  <button
                    type="button"
                    onClick={() => onDelete(m.id)}
                    className="text-muted-foreground hover:text-error transition-colors p-1 cursor-pointer rounded focus:outline-none focus:ring-2 focus:ring-ring disabled:opacity-40 disabled:cursor-not-allowed"
                    title={`Delete alignment ${pairName(m)}`}
                    aria-label={`Delete alignment ${pairName(m)}`}
                    {...readOnly.props}
                  >
                    <Trash2 size={12} aria-hidden="true" />
                  </button>
                </div>
              ),
            }}
          />
        )}

      </div>
    </div>
  );
};
