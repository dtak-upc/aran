import React from 'react';
import { InfoTip } from './InfoTip';
import { PromptHeader } from './TerminalCard';
import { Table, type TableColumn, type TableSort } from './ui/Table';

/**
 * A list page's table: the terminal-prompt header, an empty state, and the one `Table` primitive
 * (sortable headers with `aria-sort`, keyboard rows, a pinned actions column — UI audit C4). The
 * row's primary control is the element its name cell marks `data-row-primary`, normally a link to
 * the object (J2-F28).
 */

/** A column; `R` defaults to any object so a view can declare its columns before its rows. */
export type Column<R = object> = TableColumn<R>;

interface DataTableProps<R> {
  command: string;
  /** Concept explanation rendered as an `InfoTip` after the header — pass a
   *  `CONCEPTS` entry when the table's subject is jargon (see `lib/concepts.ts`). */
  info?: string;
  columns: ReadonlyArray<TableColumn<NoInfer<R>>>;
  rows: R[];
  onRowClick?: (row: R) => void;
  emptyMessage?: React.ReactNode;
  renderCell?: Record<string, (row: R) => React.ReactNode>;
  /** Optional `data-testid` for each row's `<tr>`, e.g. `(row) => `repos-row-${row.name}``. */
  getRowTestId?: (row: R) => string;
  /** The order, when the page keeps it (in the URL); without it the table keeps its own. */
  sort?: TableSort | null;
  onSortChange?: (sort: TableSort | null) => void;
}

export function DataTable<R>({
  command,
  info,
  columns,
  rows,
  onRowClick,
  emptyMessage = 'No data available.',
  renderCell,
  getRowTestId,
  sort,
  onSortChange,
}: DataTableProps<R>) {
  return (
    <div className="bg-card border border-border rounded overflow-hidden">
      <PromptHeader command={command} info={info && <InfoTip text={info} label={command} />} />

      {rows.length === 0 ? (
        <div className="flex items-center justify-center py-16 px-4">
          {emptyMessage}
        </div>
      ) : (
        <Table
          columns={columns as TableColumn<R>[]}
          rows={rows}
          rowKey={(row, i) => {
            const id = (row as { id?: unknown }).id;
            return typeof id === 'string' ? id : String(i);
          }}
          renderCell={renderCell}
          onRowClick={onRowClick}
          getRowTestId={getRowTestId}
          caption={command}
          sort={sort}
          onSortChange={onSortChange}
        />
      )}
    </div>
  );
}
