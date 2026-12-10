import React, { useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown } from 'lucide-react';
import { nextSort, sortRows, type SortValue, type TableSort } from '@/lib/tableSort';
import { FOCUSABLE } from './focusTrap';

/**
 * The one data table (UI audit J8-F20, J8-F10, J2-F28): a real `<table>` with sortable headers that
 * say how they sort (`aria-sort`, WAI-ARIA APG "sortable table"), rows the keyboard can walk, and
 * an actions column that stays on screen.
 *
 * - **Sorting**: a sortable column's header is a button; pressing it sorts ascending, then
 *   descending. Only the sorted column carries `aria-sort`, as the APG example does. Values compare
 *   by type (`compareCells`, the workbench result table's comparator: numbers as numbers, nulls
 *   last). The order can be held by the caller (`sort`/`onSortChange`) so it lives in the URL, and
 *   the rows ordered by the caller too (`presorted`) where this comparator cannot give the order: a
 *   locale's collation, a row kept last whatever the sort, a first press that sorts a date newest
 *   first (Administration's lists, J7-F17).
 * - **Rows**: a row's primary control — the element marked `data-row-primary` (a link to the
 *   object, J2-F28), else, or while that one is disabled (a candidate already added), its first
 *   focusable — is where ArrowUp/ArrowDown/Home/End move focus, from anywhere in a row; Enter on a
 *   link opens it natively, Ctrl/⌘-click opens a new tab. A pointer click on the row's empty
 *   space activates it (`onRowClick`), but never a click that landed on a control inside it — the
 *   A5 lesson of a row click pressing Retry. A text field, a select or a radio keeps the arrow keys
 *   while it has focus; a checkbox has no use for them, so a list whose rows are picked by one (a
 *   review queue) walks from it as from a link. The first-focusable fallback is never a control
 *   that keeps them, since the next press would change its value (a member's role select), and a
 *   row with nothing else enabled is passed over rather than stopping the walk (a revoked token,
 *   the unattributed usage row).
 * - **Row state**: `getRowAttributes` gives a row a class for its state (a flagged or a revoked row)
 *   and the `data-*` facts a page object reads off it (its rank, its two sides) — never its testid,
 *   which is `getRowTestId`'s alone: a page object counts rows by that prefix, so a second source
 *   could rename a row out of the count with no type error.
 * - **The table itself**: `id` and `testId` go on the `<table>`, for what finds the table rather
 *   than a row in it — a tour step's anchor (`#tour-products-list`), a test's `getByTestId`. Put on
 *   a wrapper instead, each caller would pick its own, and what they find would no longer be the
 *   element its caption names.
 * - **Detail rows**: what a row expands — its evidence, an editor for what it will become, a
 *   confirmation it asks for — renders (`renderDetail`) as a row of its own directly under it, one
 *   cell across every column, so it follows its row through a sort. It is not a row of the list:
 *   the arrow keys pass over it (from inside one they move to the nearest listed row that way), it
 *   carries no row testid unless `getDetailTestId` names one, and a row click does not reach it.
 * - **Empty**: `empty` is said in one full-width row when there are no rows, so the headings stay
 *   and the table says why it holds none.
 * - **Pinned columns**: a column marked `sticky: 'right'` (the actions) stays at the right edge while
 *   the table scrolls sideways, so the row's actions are never clipped off a 1280 px screen
 *   (J2-F28); `sticky: 'left'` pins the name, so a row that has scrolled sideways still says what it
 *   is (J8-F15, D1). A pin covers whatever scrolls under it, so **a pin has to leave the rest of
 *   the row a window to scroll in** — that decides where each one applies:
 *   - the actions alone are pinned at every width, as before D1;
 *   - in a table that also pins a name, the actions are pinned from 768 px (`md`, where the drawer
 *     ends) and the name from 1024 px (`lg`). On a phone (326 px of box) the name cell (~300 px)
 *     and the actions (~180 px) are wider than the box, and the first fix, which pinned both from
 *     768 px, left a 160 px window at 768 px: a failed row's Retry and every unpinned column could
 *     never be scrolled into view. From 1024 px the box is ≥ 900 px and a pinned name is capped at
 *     22 rem, so the two pins take at most 62 % of it;
 *   - **a left-pinned cell is bounded** (`lg:max-w-[22rem]`, overflow hidden, on a block inside the
 *     `<td>`: a table cell's own max-width is undefined in CSS): its content wraps or is cut with
 *     the whole text on hover, instead of widening the pin to the box. Below `lg` the
 *     row scrolls as one, so a cell that must stay with the name (a status, a failure) belongs in
 *     the name's own cell, on a line of its own.
 * - **Sticky header**: a table bounded in height (`scrollBoxClassName`, e.g. `max-h-72`) keeps its
 *   headings on screen while its rows scroll (`stickyHeader`). Both belong to the table's own box:
 *   a heading sticks to its nearest scroll container, and that box is one even when it is meant to
 *   scroll only sideways (`overflow-x: auto` computes `overflow-y` to `auto`). A caller that bounds
 *   the height on a div of its own scrolls the rows there while the headings stick to the inner box,
 *   which never scrolls vertically, so they scroll away with the rows — and the sideways scrollbar
 *   sinks to the bottom of the whole table (the Tier D merge review). Exemplars: Snowsight's and
 *   BigQuery Studio's result grids are one box, headings pinned, both scrollbars on its edges.
 */

export interface TableColumn<R> {
  key: string;
  label: string;
  /** Read by a screen reader when `label` is empty (an index or an actions column). */
  srLabel?: string;
  /** The heading's tooltip, for what its values are that the label is too short to say (an estimate, a roll-up). */
  title?: string;
  width?: string;
  mono?: boolean;
  num?: boolean;
  align?: 'left' | 'right';
  /** Sorts by this value; `true` sorts by the row's own field of this key. Omitted: not sortable. */
  sortValue?: SortValue<R>;
  sticky?: 'left' | 'right';
  /** The row's position as shown (01, 02, …), after sorting — not a field of the row. */
  rowNumber?: true;
  /** Let this column's text wrap onto several lines (a sentence); the rest of the row aligns to its top. */
  wrap?: true;
}

export type { TableSort } from '@/lib/tableSort';

/** A row's state class and the `data-*` attributes a page object reads; its testid is `getRowTestId`'s. */
export type TableRowAttributes = { className?: string; 'data-testid'?: never } & {
  [attribute: `data-${string}`]: string | number | boolean | undefined;
};

interface TableProps<R> {
  columns: TableColumn<R>[];
  rows: R[];
  rowKey: (row: R, index: number) => string;
  renderCell?: Record<string, (row: R, index: number) => React.ReactNode>;
  onRowClick?: (row: R) => void;
  getRowTestId?: (row: R) => string | undefined;
  getRowAttributes?: (row: R) => TableRowAttributes;
  /** A row's detail, rendered as a full-width row under it; `null`, `undefined` or `false` renders none. */
  renderDetail?: (row: R, index: number) => React.ReactNode;
  getDetailTestId?: (row: R) => string | undefined;
  /** Said in one full-width row when `rows` is empty; without it an empty table has no body rows. */
  empty?: React.ReactNode;
  /** The table's accessible name, rendered as a visually hidden caption. */
  caption?: string;
  /** The `<table>` element's own `id` and `data-testid`. */
  id?: string;
  testId?: string;
  /** Controlled sort (e.g. from the URL). Without it the table keeps its own. */
  sort?: TableSort | null;
  onSortChange?: (sort: TableSort | null) => void;
  /**
   * The rows arrive in the order `sort` names and the Table never reorders them: a heading still
   * sorts and says how, through `onSortChange` and `aria-sort`, and a column's `sortValue` only
   * marks it sortable.
   */
  presorted?: boolean;
  /**
   * A sortable heading's description, shown on hover and read after its name: the order it holds
   * and what a press will do, where the caller decides that (a presorted table's next order).
   */
  sortTitle?: (column: TableColumn<R>, sort: TableSort | null) => string | undefined;
  initialSort?: TableSort | null;
  className?: string;
  /** Appended to the table's own scroll box: a height bound (`max-h-72`) goes here, never on a wrapper. */
  scrollBoxClassName?: string;
  /** Keep the heading row at the top of the scroll box while the rows scroll (needs a height bound). */
  stickyHeader?: boolean;
}

/** Read a row's field by column key, whatever the caller's row type. */
function field(row: unknown, key: string): unknown {
  return (row as Record<string, unknown>)[key];
}

function defaultCell(value: unknown): React.ReactNode {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

/** A detail or an empty line is shown unless it is `null`, `undefined` or `false`, as React renders them. */
const isShown = (node: React.ReactNode) => node !== null && node !== undefined && node !== false;

/** A focused text field, select or radio keeps the arrow keys; a checkbox has no use for them. */
const KEEPS_ARROWS = 'input:not([type="checkbox"]), select, textarea, [contenteditable="true"]';

function primaryOf(row: Element): HTMLElement | null {
  return row.querySelector<HTMLElement>('[data-row-primary]:not(:disabled)')
    ?? Array.from(row.querySelectorAll<HTMLElement>(FOCUSABLE)).find((el) => !el.matches(KEEPS_ARROWS))
    ?? null;
}

export function Table<R>({
  columns,
  rows,
  rowKey,
  renderCell,
  onRowClick,
  getRowTestId,
  getRowAttributes,
  renderDetail,
  getDetailTestId,
  empty,
  caption,
  id,
  testId,
  sort: controlled,
  onSortChange,
  presorted = false,
  sortTitle,
  initialSort = null,
  className = '',
  scrollBoxClassName = '',
  stickyHeader = false,
}: TableProps<R>) {
  const [own, setOwn] = useState<TableSort | null>(initialSort);
  const sort = controlled !== undefined ? controlled : own;
  const setSort = (next: TableSort | null) => {
    if (controlled === undefined) setOwn(next);
    onSortChange?.(next);
  };
  const sorted = useMemo(() => (presorted ? rows : sortRows(rows, columns, sort)), [presorted, rows, columns, sort]);

  const onBodyKeyDown = (e: React.KeyboardEvent<HTMLTableSectionElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
    const target = e.target as HTMLElement;
    if (target.closest(KEEPS_ARROWS)) return;
    const row = target.closest('tr');
    if (!row || row.parentElement !== e.currentTarget) return;
    const all = Array.from(e.currentTarget.rows);
    const at = all.indexOf(row as HTMLTableRowElement);
    // The rows that way, nearest first: a detail row is not one of the list's.
    const way =
      e.key === 'ArrowDown' ? all.slice(at + 1)
        : e.key === 'ArrowUp' ? all.slice(0, at).reverse()
          : e.key === 'Home' ? all
            : all.slice().reverse();
    const focusTarget = way
      .filter((r) => !r.hasAttribute('data-table-detail'))
      .map(primaryOf)
      .find((el) => el !== null);
    if (!focusTarget) return;
    e.preventDefault();
    focusTarget.focus();
  };

  // A table with a wrapping column has rows of unequal height: every cell aligns to the top.
  const wrapsRows = columns.some((c) => c.wrap);

  // A table that pins a name as well as its actions starts the actions at `md` and the name at
  // `lg`; a table with only actions keeps them at every width. Every utility carries its
  // breakpoint, the fill and the shadow too: an unpinned cell keeps the row's own hover. Class
  // strings are whole literals so Tailwind sees them.
  const pinsName = columns.some((c) => c.sticky === 'left');
  const rightPin = pinsName
    ? 'md:sticky md:right-0 md:z-[1] md:bg-card md:group-hover:bg-muted md:shadow-[-10px_0_10px_-10px_rgba(0,0,0,0.35)]'
    : 'sticky right-0 z-[1] bg-card group-hover:bg-muted shadow-[-10px_0_10px_-10px_rgba(0,0,0,0.35)]';
  const rightPinHeader = pinsName ? 'md:sticky md:right-0 md:z-[1] md:bg-card' : 'sticky right-0 z-[1] bg-card';
  // A sticky header makes every heading sticky at the top at every width, so a pinned heading only
  // adds its side. Each heading carries ONE z-index — two would leave the winner to the stylesheet's
  // order: above the body's pinned cells (z-[1]), and a pinned heading above the headings that
  // scroll sideways under it (a later sibling paints over an earlier one at the same z-index).
  const headerPin = (col: TableColumn<R>): string => {
    if (!stickyHeader) {
      return col.sticky === 'right' ? rightPinHeader : col.sticky === 'left' ? 'lg:sticky lg:left-0 lg:z-[1] lg:bg-card' : '';
    }
    const side = col.sticky === 'right' ? (pinsName ? 'md:right-0' : 'right-0') : col.sticky === 'left' ? 'lg:left-0' : '';
    return `sticky top-0 bg-card ${col.sticky ? 'z-[3]' : 'z-[2]'} ${side}`;
  };
  const stickyCell = {
    right: rightPin,
    left: 'lg:sticky lg:left-0 lg:z-[1] lg:bg-card lg:group-hover:bg-muted lg:shadow-[10px_0_10px_-10px_rgba(0,0,0,0.35)]',
  };
  // The bound of a left-pinned cell sits on a block inside it, not on the `<td>`: CSS leaves
  // `max-width` on a table cell undefined, so only Chromium honoured it there and another engine
  // could widen the pin to the name's whole length. A block's max-width also caps what it
  // contributes to the column's automatic width, in every engine.
  const leftPinBound = 'lg:max-w-[22rem] lg:overflow-hidden';

  const cellContent = (col: TableColumn<R>, row: R, rowIdx: number): React.ReactNode =>
    col.rowNumber
      ? String(rowIdx + 1).padStart(2, '0')
      : renderCell?.[col.key] ? renderCell[col.key](row, rowIdx) : defaultCell(field(row, col.key));

  // The table is its own scroll box, and `relative` is load-bearing: the `sr-only` labels of the
  // index and actions headers are absolutely positioned, so without a positioned ancestor inside
  // the box they escape its clipping and widen the whole page's scroll width — the datasets list
  // scrolled the main column sideways by ~90 px at every window width (D1).
  return (
    <div className={`relative overflow-x-auto ${stickyHeader ? 'overflow-y-auto' : ''} ${scrollBoxClassName}`}>
    <table id={id} data-testid={testId} className={`w-full text-xs ${className}`}>
      {caption && <caption className="sr-only">{caption}</caption>}
      <thead>
        <tr className="border-b border-border">
          {columns.map((col) => {
            const sortable = !!col.sortValue;
            const active = sort?.key === col.key;
            const label = col.label || (col.srLabel ? <span className="sr-only">{col.srLabel}</span> : null);
            return (
              <th
                key={col.key}
                scope="col"
                aria-sort={sortable && active ? (sort!.dir === 'asc' ? 'ascending' : 'descending') : undefined}
                title={col.title}
                className={`px-4 py-2.5 font-mono text-[9px] uppercase tracking-wider text-muted-foreground font-semibold whitespace-nowrap ${
                  col.align === 'right' ? 'text-right' : 'text-left'
                } ${headerPin(col)}`}
                style={col.width ? { width: col.width } : undefined}
              >
                {sortable ? (
                  <button
                    type="button"
                    data-testid={`table-sort-${col.key}`}
                    title={sortTitle?.(col, sort)}
                    onClick={() => setSort(nextSort(sort, col.key))}
                    className={`inline-flex items-center gap-1 uppercase tracking-wider font-semibold rounded hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                      active ? 'text-foreground' : ''
                    }`}
                  >
                    {col.label || col.srLabel}
                    {active ? (
                      sort!.dir === 'asc' ? <ArrowUp size={10} aria-hidden="true" /> : <ArrowDown size={10} aria-hidden="true" />
                    ) : (
                      <ArrowUpDown size={10} aria-hidden="true" className="opacity-50" />
                    )}
                  </button>
                ) : label}
              </th>
            );
          })}
        </tr>
      </thead>
      {/* Delegation only: the keys come from the rows' own links and buttons, which keep their
          roles; the body moves focus between them. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <tbody onKeyDown={onBodyKeyDown}>
        {sorted.length === 0 && isShown(empty) && (
          <tr>
            <td colSpan={columns.length} className="px-4 py-6 text-center text-muted-foreground whitespace-normal">{empty}</td>
          </tr>
        )}
        {sorted.map((row, rowIdx) => {
          const { className: stateClass = '', 'data-testid': _notTheRowTestId, ...data } = getRowAttributes?.(row) ?? {};
          const detail = renderDetail?.(row, rowIdx);
          const hasDetail = isShown(detail);
          return (
            <React.Fragment key={rowKey(row, rowIdx)}>
              <tr
                data-testid={getRowTestId?.(row)}
                {...data}
                onClick={
                  onRowClick
                    ? (e) => {
                        // A click on a control in the row is that control's, not the row's.
                        if ((e.target as Element).closest('a, button, input, select, textarea, label')) return;
                        onRowClick(row);
                      }
                    : undefined
                }
                // A row with a detail draws no line between the two: the detail is part of it.
                className={`group ${hasDetail ? '' : 'border-b border-border/50 last:border-b-0'} transition-colors ${
                  onRowClick ? 'cursor-pointer hover:bg-muted/50' : 'hover:bg-muted/30'
                } focus-within:bg-muted/40 ${stateClass}`}
              >
                {columns.map((col) => (
                  <td
                    key={col.key}
                    className={`px-4 py-2.5 ${col.wrap ? 'whitespace-normal' : 'whitespace-nowrap'} ${wrapsRows ? 'align-top' : ''} ${col.mono ? 'font-mono' : ''} ${col.num ? 'tabular-nums' : ''} ${
                      col.align === 'right' ? 'text-right' : 'text-left'
                    } ${col.sticky ? stickyCell[col.sticky] : ''}`}
                  >
                    {col.sticky === 'left'
                      ? <div className={leftPinBound}>{cellContent(col, row, rowIdx)}</div>
                      : cellContent(col, row, rowIdx)}
                  </td>
                ))}
              </tr>
              {hasDetail && (
                <tr data-table-detail="" data-testid={getDetailTestId?.(row)} className="border-b border-border/50 last:border-b-0">
                  <td colSpan={columns.length} className="px-4 pt-0 pb-2.5 whitespace-normal text-left">{detail}</td>
                </tr>
              )}
            </React.Fragment>
          );
        })}
      </tbody>
    </table>
    </div>
  );
}
