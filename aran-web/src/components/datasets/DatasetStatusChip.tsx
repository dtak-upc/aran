import React from 'react';
import type { ResolvedStatus } from '@/lib/jobs';
import { Chip } from '@/components/ui/Chip';
import { DATASET_STATUS_TONE } from '@/lib/statusTone';

/**
 * The dataset's lifecycle as one chip in its page's header (UI Tier C1): the same resolution the
 * list's row badge reads (`resolveDatasetStatus` — the row's status corrected by its latest job),
 * in words, with the failure's reason on hover and in the accessible name. The list keeps its own
 * badges: their literal texts are e2e contracts. Both take their tone from
 * `DATASET_STATUS_TONE` (lib/statusTone), so the list and the page cannot disagree about what
 * colour a state is (D2).
 */
const STYLES: Record<string, { label: string; note: string }> = {
  READY: { label: 'Ready', note: 'Its columns have been read.' },
  PENDING: { label: 'Bootstrapping…', note: 'Its source schema is being read.' },
  FAILED: { label: 'Failed', note: 'Its last bootstrap, import or refresh failed.' },
  DRIFTED: {
    label: 'Schema drift',
    note: 'The source changed shape in a way that breaks existing alignments; the previous schema is still served until you decide.',
  },
};

export const DatasetStatusChip: React.FC<{ resolved: ResolvedStatus<string> }> = ({ resolved }) => {
  const style = STYLES[resolved.status] ?? { label: resolved.status, note: '' };
  const detail = resolved.status === 'FAILED' && resolved.reason ? `Failed: ${resolved.reason}` : style.note;
  return (
    <Chip data-testid="dataset-status" title={detail} tone={DATASET_STATUS_TONE[resolved.status] ?? 'neutral'}>
      {style.label}
      {resolved.live && resolved.stage ? <span className="ml-1 normal-case tracking-normal font-normal">· {resolved.stage}</span> : null}
      {detail && <span className="sr-only"> — {detail}</span>}
    </Chip>
  );
};
