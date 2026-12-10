import { compareCells } from './compareCells';

/**
 * How the one data table (`components/ui/Table.tsx`) orders its rows — out of the component so it
 * is asserted without a DOM, and so the URL state that holds a list's order (`?sort=name:desc`)
 * reads and writes one format.
 */

export interface TableSort {
  key: string;
  dir: 'asc' | 'desc';
}

/** A column's sort value: a function of the row, or `true` for the row's own field of that key. */
export type SortValue<R> = ((row: R) => unknown) | true;

function field(row: unknown, key: string): unknown {
  return (row as Record<string, unknown>)[key];
}

const absent = (v: unknown) => v === null || v === undefined || v === '';

/**
 * Sorts `rows` by `sort` without touching the input. Stable (ties keep their order); text compares
 * case-insensitively; numbers as numbers (`compareCells`, the workbench result table's rule); and
 * absence sorts last whichever way the column runs — it is not a smallest value.
 */
export function sortRows<R>(
  rows: R[],
  columns: ReadonlyArray<{ key: string; sortValue?: SortValue<R> }>,
  sort: TableSort | null | undefined,
): R[] {
  if (!sort) return rows;
  const col = columns.find((c) => c.key === sort.key);
  if (!col?.sortValue) return rows;
  const value = col.sortValue === true ? (r: R) => field(r, col.key) : col.sortValue;
  const sign = sort.dir === 'asc' ? 1 : -1;
  return rows
    .map((row, i) => ({ row, i, v: value(row) }))
    .sort((a, b) => {
      if (absent(a.v) || absent(b.v)) return absent(a.v) && absent(b.v) ? a.i - b.i : absent(a.v) ? 1 : -1;
      const cmp = compareCells(
        typeof a.v === 'string' ? a.v.toLowerCase() : a.v,
        typeof b.v === 'string' ? b.v.toLowerCase() : b.v,
      );
      return cmp !== 0 ? sign * cmp : a.i - b.i;
    })
    .map((x) => x.row);
}

/** The order a header press asks for: ascending, then descending, then ascending again. */
export function nextSort(current: TableSort | null | undefined, key: string): TableSort {
  if (current?.key === key && current.dir === 'asc') return { key, dir: 'desc' };
  return { key, dir: 'asc' };
}

/** `name:desc` ⇄ `{ key: 'name', dir: 'desc' }` — the URL's form. An unknown key reads as no sort. */
export function parseSort(raw: string | null, keys: readonly string[]): TableSort | null {
  if (!raw) return null;
  const [key, dir] = raw.split(':');
  if (!keys.includes(key)) return null;
  return { key, dir: dir === 'desc' ? 'desc' : 'asc' };
}

export function formatSort(sort: TableSort | null): string | null {
  return sort ? `${sort.key}:${sort.dir}` : null;
}
