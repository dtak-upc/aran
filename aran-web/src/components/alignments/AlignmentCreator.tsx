import React from 'react';
import { GitCompare, Plus, RefreshCw, Sparkles, AlertCircle } from 'lucide-react';
import type { MappingKind } from '@/services/types';
import type { SchemaNode } from './types';
import { alignmentKindsFor } from '@/lib/alignmentKinds';
import type { AlignmentOutcome } from '@/lib/alignmentOutcome';
import { queriedRelationship } from '@/lib/joinDiscovery';
import { CopyButton } from '@/components/ui/CopyButton';
import { useReadOnly } from '@/hooks/useProjectPermissions';

interface AlignmentCreatorProps {
  leftSelectedNode: SchemaNode | null;
  rightSelectedNode: SchemaNode | null;
  alignmentLabel: string;
  setAlignmentLabel: (label: string) => void;
  alignmentType: MappingKind;
  setAlignmentType: (type: MappingKind) => void;
  relationshipName: string;
  setRelationshipName: (name: string) => void;
  relationshipDirection: 'forward' | 'backward';
  setRelationshipDirection: (direction: 'forward' | 'backward') => void;
  leftDatasetId: string | null;
  rightDatasetId: string | null;
  leftGraphLoading: boolean;
  rightGraphLoading: boolean;
  suggesting: boolean;
  suggestionError: string | null;
  /** What the last "Suggest Property Alignments" run did, kept on screen (J3-F17). */
  suggestionNote?: string | null;
  addMappingError: string | null;
  /** How many join candidates the last discovery run found. */
  discoveryCandidateCount: number;
  discoveryError: string | null;
  discovering: boolean;
  /** Whether the discovery modal is showing — the status line speaks only when it is not. */
  discoveryOpen?: boolean;
  onAddAlignment: () => void;
  onSuggest: () => void;
  onOpenDiscovery: () => void;
  onRunDiscovery: () => void;
  /** "Will be queried as …" for the alignment being formed (J4-F7); null until it has a label. */
  outcome?: AlignmentOutcome | null;
  /** Accepted labels of the chosen kind — reusing one folds a source into that concept. */
  labelSuggestions?: string[];
  /** What the last add did beyond adding — e.g. enrolled a dataset it needed (J4-F15). */
  addNote?: string | null;
}

const OUTCOME_STYLE: Record<AlignmentOutcome['kind'], string> = {
  new: 'border-border bg-muted/30 text-foreground',
  joins: 'border-primary/30 bg-primary/5 text-foreground',
  unchanged: 'border-border bg-muted/30 text-muted-foreground',
  merges: 'border-warning/50 bg-warning/10 text-foreground',
  refused: 'border-error/40 bg-error/5 text-error',
};

const SIDE = {
  left: { letter: 'A', heading: 'Element A (Left)', dot: 'bg-primary', name: 'text-primary' },
  right: { letter: 'B', heading: 'Element B (Right)', dot: 'bg-accent', name: 'text-accent' },
} as const;

/** One side of the pair being aligned: the picked element, or a prompt to pick one. */
const SelectedElementCard: React.FC<{ side: 'left' | 'right'; node: SchemaNode | null }> = ({ side, node }) => {
  const tone = SIDE[side];
  return (
    <div className="bg-muted/30 border border-border p-2.5 rounded-md text-xs font-mono flex flex-col gap-1 min-h-[58px]">
      <span className="text-[8.5px] uppercase tracking-wider text-muted-foreground font-bold flex items-center gap-1">
        <span className={`w-1.5 h-1.5 rounded-full ${tone.dot}`} /> {tone.heading}
      </span>
      {node ? (
        <div className="flex items-start gap-1.5 min-w-0">
          {/* Selectable and copyable (J4-F27): the label and the IRI are what a person pastes into
              an OQL query or a bug report. `select-all` takes the whole IRI in one click even
              where it is cut off by the box. */}
          <div className="min-w-0 flex-1 select-text">
            <div className={`${tone.name} font-bold text-xs truncate`} title={node.label || node.id}>{node.label || node.id}</div>
            <div className="text-[10px] text-muted-foreground truncate select-all" title={node.iri}>
              {node.iri}
            </div>
          </div>
          <CopyButton text={node.iri} label={`the IRI of ${node.label || node.id}`} testId={`align-copy-iri-${side}`} caption="IRI" />
        </div>
      ) : (
        <span className="text-muted-foreground italic text-[11px] mt-1">Pick an element of dataset {tone.letter}</span>
      )}
    </div>
  );
};

/** The "Alignment Creator" panel: shows the two selected nodes, label/type
 *  configuration, and the three action buttons (add alignment, suggest
 *  property alignments, auto-infer join alignments). */
export const AlignmentCreator: React.FC<AlignmentCreatorProps> = ({
  leftSelectedNode,
  rightSelectedNode,
  alignmentLabel,
  setAlignmentLabel,
  alignmentType,
  setAlignmentType,
  relationshipName,
  setRelationshipName,
  relationshipDirection,
  setRelationshipDirection,
  leftDatasetId,
  rightDatasetId,
  leftGraphLoading,
  rightGraphLoading,
  suggesting,
  suggestionError,
  suggestionNote = null,
  addMappingError,
  discoveryCandidateCount,
  discoveryError,
  discovering,
  discoveryOpen = false,
  onAddAlignment,
  onSuggest,
  onOpenDiscovery,
  onRunDiscovery,
  outcome = null,
  labelSuggestions = [],
  addNote = null,
}) => {
  const readOnly = useReadOnly();
  // J4-F6: offer only the kinds this pair admits, and say why when it admits none.
  const allowed = alignmentKindsFor(leftSelectedNode?.type, rightSelectedNode?.type);
  const kindAllowed = allowed.kinds.includes(alignmentType);
  const canAdd = !!leftSelectedNode && !!rightSelectedNode && !!alignmentLabel.trim() && kindAllowed;
  return (
    <div className="bg-card border border-border rounded-lg p-4 shrink-0 flex flex-col gap-4">
      <div className="flex items-center gap-2 border-b border-border/40 pb-2">
        <GitCompare size={14} className="text-primary" />
        <h2 className="font-mono text-xs font-bold uppercase tracking-wider text-foreground">Alignment Creator</h2>
      </div>

      {/* Three rows, not four columns (J3-F22 = J4-F28): at 1440 px the old four-column grid left the
          label input about 90 px wide and the shrink-free kind select spilled over the Add and
          Auto-infer buttons. The pair, then the label and kind, then the actions — each row wraps
          rather than overlapping. */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">

        <SelectedElementCard side="left" node={leftSelectedNode} />
        <SelectedElementCard side="right" node={rightSelectedNode} />

      </div>

      <div className="flex flex-col gap-4">
        {/* Integrated Config fields */}
        <div className="flex flex-col gap-1.5">
          <span className="font-mono text-[9px] text-muted-foreground uppercase tracking-wider font-bold">Label & Type Configuration</span>
          <div className="flex flex-wrap gap-2">
            <input
              type="text"
              data-testid="align-label-input"
              aria-label="Integrated concept label"
              list="align-label-suggestions"
              placeholder="Integrated concept label"
              value={alignmentLabel}
              onChange={(e) => setAlignmentLabel(e.target.value)}
              disabled={!leftSelectedNode || !rightSelectedNode}
              className="h-8.5 flex-1 min-w-[12rem] px-2 rounded-md border border-border bg-muted/20 font-mono text-[11.5px] focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-muted-foreground text-foreground disabled:cursor-not-allowed"
            />
            <select
              data-testid="align-kind-select"
              aria-label="Alignment kind"
              value={alignmentType}
              onChange={(e) => setAlignmentType(e.target.value as MappingKind)}
              disabled={!leftSelectedNode || !rightSelectedNode}
              className="h-8.5 px-2 rounded-md border border-border bg-muted/20 font-mono text-[11.5px] text-foreground focus:outline-none focus:ring-1 focus:ring-primary w-full sm:w-auto sm:min-w-[11rem] cursor-pointer disabled:cursor-not-allowed"
            >
              <option value="class" disabled={!allowed.kinds.includes('class')}>class</option>
              <option value="datatype" disabled={!allowed.kinds.includes('datatype')}>datatype</option>
              <option value="object" disabled={!allowed.kinds.includes('object')}>object</option>
              <option value="join" disabled={!allowed.kinds.includes('join')}>join</option>
            </select>
          </div>
          <datalist id="align-label-suggestions">
            {labelSuggestions.map((l) => <option key={l} value={l} />)}
          </datalist>
          {alignmentType === 'join' && (
            <div className="flex flex-col gap-1.5 mt-1.5">
              <input
                type="text"
                data-testid="align-relationship-input"
                aria-label="Relationship name"
                placeholder={`Relationship name (default: ${queriedRelationship(alignmentLabel || 'label', '')})`}
                value={relationshipName}
                onChange={(e) => setRelationshipName(e.target.value)}
                disabled={!leftSelectedNode || !rightSelectedNode}
                className="h-8 rounded-md border border-border bg-muted/20 font-mono text-[11px] px-2 focus:outline-none focus:ring-1 focus:ring-primary placeholder:text-muted-foreground text-foreground disabled:cursor-not-allowed"
              />
              <select
                aria-label="Relationship direction"
                value={relationshipDirection}
                onChange={(e) => setRelationshipDirection(e.target.value as 'forward' | 'backward')}
                disabled={!leftSelectedNode || !rightSelectedNode}
                className="h-8 rounded-md border border-border bg-muted/20 font-mono text-[11px] px-2 text-foreground focus:outline-none focus:ring-1 focus:ring-primary cursor-pointer disabled:cursor-not-allowed"
              >
                <option value="forward">A → B (Left to Right)</option>
                <option value="backward">B → A (Right to Left)</option>
              </select>
            </div>
          )}
        </div>

        {/* Action Buttons */}
        <div className="flex flex-col gap-2">
          <div className="flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="align-add"
            onClick={onAddAlignment}
            disabled={!canAdd}
            title={allowed.reason ?? undefined}
            {...readOnly.props}
            className={`h-8.5 px-3 font-mono text-[11px] uppercase tracking-widest font-bold rounded-md flex items-center justify-center gap-1.5 transition-all border ${
              canAdd
                ? 'bg-primary/10 border-primary/40 text-primary hover:bg-primary/20 hover:border-primary/60 cursor-pointer shadow-md active:scale-[0.98]'
                : 'bg-muted/10 border-border/50 text-muted-foreground opacity-50 cursor-not-allowed'
            }`}
          >
            <Plus size={12} /> Add Alignment
          </button>
          <button
            type="button"
            data-testid="align-suggest"
            onClick={onSuggest}
            disabled={!leftDatasetId || !rightDatasetId || suggesting}
            {...readOnly.props}
            className={`h-8.5 px-3 font-mono text-[11px] uppercase tracking-widest font-bold rounded-md flex items-center justify-center gap-1.5 transition-all border ${
              leftDatasetId && rightDatasetId && !suggesting
                ? 'bg-primary/10 border-primary/30 text-primary hover:bg-primary/20 cursor-pointer shadow-md active:scale-[0.98]'
                : 'bg-muted/10 border-border/50 text-muted-foreground opacity-50 cursor-not-allowed'
            }`}
          >
            {suggesting
              ? <><RefreshCw size={12} className="animate-spin" /> Suggesting…</>
              : <><Sparkles size={12} /> Suggest Property Alignments</>}
          </button>

          <button
            type="button"
            id="tour-align-discover"
            data-testid="align-discovery-open"
            onClick={() => {
              onOpenDiscovery();
              if (discoveryCandidateCount === 0 && !discoveryError && !discovering) {
                onRunDiscovery();
              }
            }}
            disabled={!leftDatasetId || !rightDatasetId || leftGraphLoading || rightGraphLoading}
            {...readOnly.props}
            className={`h-8.5 px-3 font-mono text-[11px] uppercase tracking-widest font-bold rounded-md flex items-center justify-center gap-1.5 transition-all border ${
              leftDatasetId && rightDatasetId
                ? 'bg-secondary/15 border-secondary/40 text-secondary-foreground hover:bg-secondary/25 cursor-pointer shadow-md active:scale-[0.98]'
                : 'bg-muted/10 border-border/50 text-muted-foreground opacity-50 cursor-not-allowed'
            }`}
          >
            <Sparkles size={12} /> Auto-Infer Join Alignments
          </button>
          </div>
          {allowed.reason && (
            <div role="alert" data-testid="align-kind-refused" className="text-[10.5px] font-mono text-warning leading-snug">
              {allowed.reason}
            </div>
          )}
          {/* Discovery runs only when asked (UI-OD7); a run finishing behind a closed modal says
              so here instead of reopening it over whatever the user moved on to. */}
          <p data-testid="align-discovery-status" aria-live="polite" className="text-[10.5px] font-mono text-muted-foreground min-h-[1em]">
            {discoveryOpen ? null
              : discovering ? 'Finding join candidates…'
                : discoveryError ? 'Discovery failed — open it for the reason.'
                  : discoveryCandidateCount > 0
                    ? `${discoveryCandidateCount} join candidate${discoveryCandidateCount === 1 ? '' : 's'} found — open to review.`
                    : null}
          </p>
        </div>
      </div>

      {outcome && leftSelectedNode && rightSelectedNode && kindAllowed && (
        <div
          data-testid="align-outcome"
          data-kind={outcome.kind}
          className={`p-2.5 border rounded-md text-[11px] leading-relaxed ${OUTCOME_STYLE[outcome.kind]}`}
        >
          {/* The live region holds the sentence alone. The copy button used to sit inside it, so a
              screen reader re-announced the whole outcome along with the button's own "Copied". */}
          <span role="status">
            {outcome.queriedAs && (
              <span className="font-mono font-semibold mr-1">
                Will be queried as <code className="bg-muted/60 px-1 rounded select-all">{outcome.queriedAs}</code>.
              </span>
            )}
            {outcome.queriedAs ? ' ' : ''}
            {outcome.sentence}
          </span>
          {outcome.queriedAs && (
            <CopyButton text={outcome.queriedAs} label={`the OQL name ${outcome.queriedAs}`} testId="align-copy-oql-name" caption="OQL name" className="ml-1.5 align-middle" />
          )}
        </div>
      )}

      {addNote && (
        <div role="status" data-testid="align-add-note" className="p-2.5 bg-muted/30 border border-border rounded-md text-[10.5px] font-mono text-foreground">
          {addNote}
        </div>
      )}

      {suggestionNote && !suggestionError && (
        <div role="status" data-testid="align-suggest-outcome" className="p-2.5 bg-muted/30 border border-border rounded-md text-[10.5px] font-mono text-foreground">
          {suggestionNote}
        </div>
      )}

      {(addMappingError || suggestionError) && (
        <div className="p-2.5 bg-error/5 border border-error/20 rounded-md text-[10.5px] font-mono text-error flex items-start gap-2">
          <AlertCircle size={13} className="shrink-0 mt-0.5" />
          <span>{addMappingError ?? suggestionError}</span>
        </div>
      )}
    </div>
  );
};
