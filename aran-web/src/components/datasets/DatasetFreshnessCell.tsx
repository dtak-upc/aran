import React from 'react';
import { AlertTriangle } from 'lucide-react';
import type { Dataset } from '@/services/types';
import { freshnessSummary } from '@/lib/freshness';

type Row = Pick<Dataset, 'accessMode' | 'refresh' | 'pendingVersion' | 'name'>;

/**
 * The datasets list's Freshness column (audit J2-F17): how old the data a query reads is, how it is
 * kept fresh, and the two states that need someone — a refresh that keeps failing, a new version
 * held for review. The list used to show none of it, so "every hour" could be stalled for a week
 * with nothing on the row.
 */
export const DatasetFreshnessCell: React.FC<{ row: Row }> = ({ row }) => {
  const { text, warn, title } = freshnessSummary(row);
  return (
    <span
      data-testid={`datasets-freshness-${row.name}`}
      title={title}
      className={`inline-flex items-center gap-1 font-mono text-[10.5px] ${warn ? 'text-warning' : 'text-muted-foreground'}`}
    >
      {warn && <AlertTriangle size={11} className="shrink-0" aria-hidden="true" />}
      <span className="truncate">{text}</span>
      <span className="sr-only">{title}</span>
    </span>
  );
};
