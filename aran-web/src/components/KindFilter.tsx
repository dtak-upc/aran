import React from 'react';
import type { RepositoryType } from '@/services/types';
import { KIND_FILTER_VALUES, REPOSITORY_KIND_SHORT } from '@/lib/repositoryKinds';

/**
 * The kind filter above the Datasets and Repositories lists — one component and one label map, so
 * the filter offers every kind a row can be (the Datasets list had no Tap, J2-F28) and calls each
 * one what the row's chip calls it. A group of toggle buttons: each says whether it is pressed.
 */
export const KindFilter: React.FC<{
  value: string;
  onChange: (next: 'all' | RepositoryType) => void;
  /** What is being filtered, for the group's name ("Filter datasets by kind"). */
  noun: string;
  testIdPrefix: string;
}> = ({ value, onChange, noun, testIdPrefix }) => (
  <div role="group" aria-label={`Filter ${noun} by kind`} className="flex flex-wrap items-center gap-1.5 font-mono text-[10.5px]">
    {KIND_FILTER_VALUES.map((kind) => (
      <button
        key={kind}
        type="button"
        aria-pressed={value === kind}
        data-testid={`${testIdPrefix}-kind-${kind}`}
        onClick={() => onChange(kind)}
        className={`h-8 px-3 rounded-md uppercase tracking-wider font-semibold border transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
          value === kind
            ? 'border-primary/50 bg-primary/10 text-primary'
            : 'border-border/60 bg-muted/10 text-muted-foreground hover:text-foreground'
        }`}
      >
        {kind === 'all' ? 'All' : REPOSITORY_KIND_SHORT[kind]}
      </button>
    ))}
  </div>
);
