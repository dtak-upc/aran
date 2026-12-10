import React from 'react';

/**
 * What each outline on a schema graph means (UI audit J4-F20: a class and a property differed by
 * a 4 px dot). The outlines are `schema-graph.js`'s `NODE_SHAPES`; this draws the same corner
 * radius, dash and class bar, so the legend and the canvas cannot disagree. `kinds` limits it to
 * what the graph on screen holds.
 */
const ENTRIES: Array<{ kind: string; label: string; rx: number; dash?: string; bar?: boolean; double?: boolean; color: string }> = [
  { kind: 'class', label: 'Class', rx: 2, bar: true, color: 'var(--primary)' },
  { kind: 'integrated', label: 'Integrated class', rx: 2, bar: true, double: true, color: 'var(--success)' },
  { kind: 'datatype', label: 'Property', rx: 6, color: 'var(--accent)' },
  { kind: 'object', label: 'Relationship', rx: 2, dash: '3 2', color: 'var(--accent)' },
  { kind: 'xsd', label: 'Datatype (xsd)', rx: 4, dash: '1 2', color: 'var(--muted-foreground)' },
];

export const SchemaGraphLegend: React.FC<{ kinds?: ReadonlySet<string>; testId?: string }> = ({ kinds, testId }) => (
  <ul data-testid={testId} aria-label="Legend" className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-mono text-muted-foreground">
    {ENTRIES.filter((e) => !kinds || kinds.has(e.kind)).map((e) => (
      <li key={e.kind} className="flex items-center gap-1">
        <svg width="22" height="12" aria-hidden="true" focusable="false">
          {e.double && <rect x="0.5" y="0.5" width="21" height="11" rx={e.rx + 1} fill="none" stroke={e.color} strokeWidth="1" />}
          <rect x="2" y="2" width="18" height="8" rx={e.rx} fill="var(--card)" stroke="var(--border)" strokeDasharray={e.dash} strokeWidth="1" />
          {e.bar && <rect x="3.5" y="3.5" width="2" height="5" fill={e.color} />}
        </svg>
        {e.label}
      </li>
    ))}
  </ul>
);
