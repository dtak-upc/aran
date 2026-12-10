import React, { useEffect, useId, useRef, useState } from 'react';
import type { SchemaRow } from '@/lib/schemaTree';
import { schemaRowName } from '@/lib/schemaTree';
import type { SchemaNode } from './types';

/**
 * The list twin of one side's schema graph (UI audit J4-F3, J4-P2): every class and property as an
 * option of a single-select listbox. A keyboard-only or screen-reader engineer could not create a
 * manual alignment while the graph was the only picker; this is the same choice, reachable the way
 * a list is — Tab in, arrows to move, Enter or Space to choose, Home/End to jump — and it holds
 * every element even when the graph draws only the structure of a wide source (J4-F20).
 *
 * WAI-ARIA listbox pattern with `aria-activedescendant`, as the command palette uses: focus stays
 * on the list, the active option is announced, and the chosen one carries `aria-selected`.
 */
interface SchemaNodeListProps {
  side: 'left' | 'right';
  rows: SchemaRow[];
  selectedId: string | null;
  onSelect: (node: SchemaNode) => void;
  /** The list's accessible name, e.g. "Elements of dataset A, acm_papers.csv". */
  label: string;
  /** Rows before the search filtered them — "3 of 40 shown". */
  totalCount: number;
}

const KIND_STYLE: Record<SchemaRow['kind'], string> = {
  class: 'text-primary',
  property: 'text-foreground',
  relationship: 'text-accent',
};

export const SchemaNodeList: React.FC<SchemaNodeListProps> = ({ side, rows, selectedId, onSelect, label, totalCount }) => {
  const baseId = useId();
  const optionId = (i: number) => `${baseId}-opt-${i}`;
  const selectedIndex = rows.findIndex((r) => r.node.id === selectedId);
  const [active, setActive] = useState(() => Math.max(0, selectedIndex));
  const listRef = useRef<HTMLDivElement>(null);
  const activeIndex = rows.length === 0 ? -1 : Math.min(active, rows.length - 1);

  // Keep the active option in view as arrows move it; the scroll is the browser's, not React's.
  useEffect(() => {
    if (activeIndex < 0) return;
    const el = listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(optionId(activeIndex))}`);
    el?.scrollIntoView?.({ block: 'nearest' });
    // optionId is derived from a stable useId.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIndex]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (rows.length === 0) return;
    const move = (to: number) => {
      e.preventDefault();
      setActive(Math.max(0, Math.min(rows.length - 1, to)));
    };
    switch (e.key) {
      case 'ArrowDown': move(activeIndex + 1); break;
      case 'ArrowUp': move(activeIndex - 1); break;
      case 'Home': move(0); break;
      case 'End': move(rows.length - 1); break;
      case 'PageDown': move(activeIndex + 10); break;
      case 'PageUp': move(activeIndex - 10); break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        if (activeIndex >= 0) onSelect(rows[activeIndex].node);
        break;
      default:
    }
  };

  return (
    <div className="flex flex-col min-h-0 h-full w-full">
      <div
        ref={listRef}
        hidden={rows.length === 0}
        role="listbox"
        tabIndex={0}
        aria-label={label}
        aria-activedescendant={activeIndex >= 0 ? optionId(activeIndex) : undefined}
        data-testid={`align-${side}-list`}
        onKeyDown={onKeyDown}
        className="flex-1 min-h-0 overflow-y-auto py-1 font-mono text-[11.5px] focus:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        {rows.map((r, i) => {
          const name = r.node.label ?? r.node.id;
          const selected = r.node.id === selectedId;
          return (
            <div
              key={r.node.id}
              id={optionId(i)}
              role="option"
              aria-selected={selected}
              aria-label={schemaRowName(r)}
              data-testid={`align-${side}-node-${name}`}
              data-iri={r.node.iri}
              data-kind={r.kind}
              tabIndex={-1}
              onClick={() => { setActive(i); onSelect(r.node); }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                e.stopPropagation();
                setActive(i);
                onSelect(r.node);
              }}
              className={`flex items-center gap-2 px-3 py-1 cursor-pointer select-text ${
                r.depth === 1 ? 'pl-7' : ''
              } ${selected ? 'bg-primary/15 text-foreground' : 'hover:bg-muted/40'} ${
                i === activeIndex ? 'outline outline-1 outline-primary/60 -outline-offset-1' : ''
              }`}
            >
              <span aria-hidden="true" className={`shrink-0 text-[9px] uppercase tracking-wider w-[52px] ${KIND_STYLE[r.kind]}`}>
                {r.kind === 'relationship' ? 'rel' : r.kind === 'property' ? 'prop' : 'class'}
              </span>
              <span className={`truncate ${r.kind === 'class' ? 'font-semibold' : ''}`} title={r.node.iri}>
                {r.ambiguous ? r.path : name}
              </span>
              {r.range && (
                <span aria-hidden="true" className="ml-auto shrink-0 text-[10px] text-muted-foreground">{r.range}</span>
              )}
            </div>
          );
        })}
      </div>
      {rows.length === 0 && (
        <p className="px-3 py-4 text-center text-[11px] text-muted-foreground">
          {totalCount === 0 ? 'This schema has no elements to align.' : 'No element matches the search.'}
        </p>
      )}
      <div className="px-3 py-1 border-t border-border/50 text-[10px] font-mono text-muted-foreground" aria-live="polite">
        {rows.length === totalCount ? `${totalCount} elements` : `${rows.length} of ${totalCount} elements shown`}
      </div>
    </div>
  );
};
