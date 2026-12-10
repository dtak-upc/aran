import React from 'react';
import type { Dataset } from '@/services/types';
import { datasetShownName } from '@/lib/datasetName';

type Named = Pick<Dataset, 'name' | 'displayLabel'>;

/**
 * A dataset's name in a list cell or a link (UI-OD8): its label, and — when it has one — its
 * identifier beside it in the identifier's own type, so two datasets labelled alike stay apart and
 * the name OQL and URLs use is never hidden. Without a label the identifier is the name.
 *
 * `fit` is for a bounded box (the datasets list's pinned name cell, 22 rem): the parent is a flex
 * row, and a long label is what gives way — cut with an ellipsis — while the identifier keeps its
 * whole width (it is cut only when it alone is wider than the box). Cutting the pair as one line
 * hid the identifier behind any label long enough to fill the cell (Tier D review).
 */
export const DatasetName: React.FC<{ dataset: Named; fit?: boolean }> = ({ dataset, fit = false }) => {
  const shown = datasetShownName(dataset);
  if (shown === dataset.name) {
    return fit ? <span className="min-w-0 truncate">{dataset.name}</span> : <>{dataset.name}</>;
  }
  return (
    <>
      <span className={fit ? 'font-sans min-w-0 truncate' : 'font-sans'}>{shown}</span>
      <span
        className={`ml-1.5 text-[10px] text-muted-foreground${fit ? ' shrink-0 max-w-[calc(100%-0.375rem)] truncate' : ''}`}
        title="Identifier — classes and live tables are named from it"
      >
        {dataset.name}
      </span>
    </>
  );
};

/**
 * The dataset page's title (UI-OD8). The identifier keeps `dataset-detail-name` — the e2e page
 * object checks which dataset is open by it — and a label, when there is one, is the title above.
 */
export const DatasetTitle: React.FC<{ dataset: Named }> = ({ dataset }) => {
  const shown = datasetShownName(dataset);
  if (shown === dataset.name) {
    return <span className="font-mono text-[14px]" data-testid="dataset-detail-name">{dataset.name}</span>;
  }
  return (
    <span className="flex items-baseline gap-2 min-w-0">
      <span className="font-sans text-[14px] truncate" data-testid="dataset-detail-label">{shown}</span>
      <span
        className="font-mono text-[11px] text-muted-foreground"
        title="Identifier — classes and live tables are named from it, so it does not change"
        data-testid="dataset-detail-name"
      >
        {dataset.name}
      </span>
    </span>
  );
};
