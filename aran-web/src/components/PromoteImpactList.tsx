import React, { useId } from 'react';
import { Link } from 'react-router-dom';
import { localName } from '@/lib/iri';
import { productPath } from '@/lib/objectPaths';
import type { PromoteImpact, PromoteImpactProduct } from '@/services/types';

/** What the promote confirmation shows under "What this takes with it". */
export type PromoteImpactState =
  | { kind: 'loading' }
  | { kind: 'ready'; impact: PromoteImpact }
  | { kind: 'failed'; message: string };

/** Each list shows this many and counts the rest: a dialog is read, not scrolled through. */
const SHOWN = 5;

const classes = (iris: string[]) => iris.map(localName).join(', ');

function ProductLine({ p }: { p: PromoteImpactProduct }) {
  const name = <Link to={productPath(p.id)} className="underline underline-offset-2 hover:text-primary">{p.name}</Link>;
  const kind = p.accessMode === 'VIRTUAL' ? ' (virtual)' : '';
  switch (p.effect) {
    case 'STOPS_WORKING':
      return <>{name}{kind} stops working: it reads {classes(p.classIris)}, which this removes.</>;
    case 'REFRESH_FAILS':
      return <>{name} reads {classes(p.classIris)}, which this removes: it keeps serving its snapshot, and its next refresh fails.</>;
    default:
      return <>{name}{kind} reads {classes(p.classIris)}, which this changes.</>;
  }
}

function Capped<T>({ items, render, keyOf }: { items: T[]; render: (item: T) => React.ReactNode; keyOf: (item: T) => string }) {
  if (items.length === 0) return null;
  return (
    <ul className="list-disc pl-4 space-y-0.5">
      {items.slice(0, SHOWN).map((item) => <li key={keyOf(item)}>{render(item)}</li>)}
      {items.length > SHOWN && <li className="list-none text-muted-foreground">and {items.length - SHOWN} more</li>}
    </ul>
  );
}

/**
 * What a promote takes with it for its project's products and enforced rules, as the server
 * read it. A product is named with a link so it can be checked before the promote; whether a
 * product that reads a changed class still works is not known, so it is said to read the class,
 * never to break. A failed read is said, and leaves the decision to the person.
 */
export const PromoteImpactList: React.FC<{ state: PromoteImpactState }> = ({ state }) => {
  const headingId = useId();
  const impact = state.kind === 'ready' ? state.impact : null;
  const reaching = impact?.products.filter((p) => p.effect !== null) ?? [];
  // Worst first: what stops working, then what fails at its next refresh, then what only reads a change.
  const order = { STOPS_WORKING: 0, REFRESH_FAILS: 1, READS_CHANGED_CLASS: 2 };
  reaching.sort((a, b) => order[a.effect ?? 'READS_CHANGED_CLASS'] - order[b.effect ?? 'READS_CHANGED_CLASS']);
  const stale = impact?.products.filter((p) => p.turnsStale).length ?? 0;
  return (
    <section aria-labelledby={headingId} data-testid="promote-impact" className="flex flex-col gap-1.5 text-[11.5px] leading-relaxed text-foreground">
      <h3 id={headingId} className="text-[10px] font-mono font-bold uppercase tracking-wider">What this takes with it</h3>
      {state.kind === 'loading' && (
        <p role="status" className="text-[11px] font-mono text-muted-foreground">Reading which products and rules this reaches…</p>
      )}
      {state.kind === 'failed' && (
        <p className="text-warning">
          The products and rules of this project that this reaches could not be read ({state.message}). Nothing has
          been promoted: you can still promote, or cancel and try again.
        </p>
      )}
      {impact && (
        <>
          {reaching.length === 0 && impact.rules.length === 0 && (
            <p className="text-muted-foreground">No product or enforced rule of this project reads what this removes or changes.</p>
          )}
          <Capped items={reaching} keyOf={(p) => p.id} render={(p) => <ProductLine p={p} />} />
          {stale > 0 && (
            <p>{stale} materialized product{stale === 1 ? '' : 's'} of this project turn{stale === 1 ? 's' : ''} stale until refreshed.</p>
          )}
          <Capped items={impact.rules} keyOf={(r) => r.id} render={(r) => (
            <>The enforced rule <code className="font-mono">{r.expression}</code> on {localName(r.classIri)}, which this removes, stops applying.</>
          )} />
        </>
      )}
    </section>
  );
};
