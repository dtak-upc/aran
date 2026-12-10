import { useMemo, useRef, useState } from 'react';
import { QueryRunResult } from '../services/types';
import { compareCells } from '@/lib/compareCells';
import { selectionToTsv } from '@/lib/resultTsv';
import './resultTable.css';

/**
 * The sortable result table, extracted verbatim from the workbench's ResultPanel
 * (M8) so the data-product preview renders rows exactly the way the workbench does.
 * Styling comes from its own resultTable.css, so it renders the same in any host.
 *
 * Every page row is in the DOM (the e2e page object reads `tbody tr` with `evaluateAll`), each
 * `<th>`'s FIRST text node is its label (`WorkbenchPage.column()` reads exactly that), and a NULL
 * renders as `∅`. What is added after the label — the type badge, the IRI copy — is elements, never
 * a second text node before it.
 */
export function ResultTable({ result: r, pageOnly = false, onCopyIri }: {
  result: QueryRunResult;
  /**
   * The rows are one page of a larger result (audit §4.3 S4, R5): sorting reorders this page, not
   * the result, and every header says so rather than letting a sorted page pass for the top rows.
   */
  pageOnly?: boolean;
  /** Offered as a copy button on each header whose full property IRI differs from its label. */
  onCopyIri?: (iri: string) => void;
}) {
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortAsc, setSortAsc] = useState(true);
  const table = useRef<HTMLTableElement>(null);

  // Reset sort when the result identity changes. Adjusted during render (the
  // documented alternative to an effect for "reset state when a prop changes")
  // rather than in a useEffect, so there is no stale-sorted-rows flash on the
  // render in between.
  const [prevResult, setPrevResult] = useState(r);
  if (r !== prevResult) {
    setPrevResult(r);
    setSortCol(null);
    setSortAsc(true);
  }

  function handleSort(i: number) {
    if (sortCol === i) setSortAsc(a => !a);
    else { setSortCol(i); setSortAsc(true); }
  }

  const sortedRows = useMemo(() => {
    if (!r) return [];
    if (sortCol === null) return r.rows;
    return [...r.rows].sort((a, b) => {
      const cmp = compareCells(a[sortCol], b[sortCol]);
      return sortAsc ? cmp : -cmp;
    });
  }, [r, sortCol, sortAsc]);

  /**
   * A selection across cells copies as TSV — rows and columns a spreadsheet pastes as a grid — with
   * NULL as an empty field. A selection inside one cell is left to the browser's own copy.
   */
  function onCopy(e: React.ClipboardEvent<HTMLTableElement>) {
    const sel = typeof window === 'undefined' ? null : window.getSelection();
    if (!sel || !table.current) return;
    const tsv = selectionToTsv(table.current, sel, (ri, ci) => sortedRows[ri]?.[ci]);
    if (tsv === null) return;
    e.preventDefault();
    e.clipboardData.setData('text/plain', tsv);
  }

  const sortWord = pageOnly ? 'Sort this page' : 'Sort';

  return (
    <table className="rtable" data-testid="oql-results" ref={table} onCopy={onCopy}>
      {pageOnly && sortCol !== null && (
        // R5: a sorted page is not the result's first rows in that order — the server pages in the
        // query's own order, and only ORDER BY sorts the whole result.
        <caption className="rtable-note" data-testid="oql-sort-page-note">
          Sorted this page only — the other pages are not in this order. ORDER BY in the query sorts the whole result.
        </caption>
      )}
      <thead>
        <tr>{r.headerNames.map((col, i) => {
          const iri = r.headers[i] && r.headers[i] !== col ? r.headers[i] : undefined;
          const sorted = sortCol === i ? (sortAsc ? 'ascending' : 'descending') : 'none';
          return (
            // The label stays the <th>'s FIRST text node — `WorkbenchPage.column()` reads exactly that —
            // with the column's type (run-oql's `columns`, W-B3) and the full property IRI after it.
            // The header is the sort control: focusable, Enter or Space sorts, aria-sort says how.
            <th key={i} className="th-sort" onClick={() => handleSort(i)}
              tabIndex={0} aria-sort={sorted}
              aria-label={r.columns?.[i]?.typeName ? `${col}, ${r.columns[i].typeName}` : undefined}
              onKeyDown={(e) => {
                if (e.target !== e.currentTarget) return;
                if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleSort(i); }
              }}
              title={iri ? `${iri}\n${sortWord} by ${col}` : `${sortWord} by ${col}`}>
              {col}
              {r.columns?.[i]?.typeName && <span className="th-type" data-testid="oql-col-type">{r.columns[i].typeName}</span>}
              {iri && onCopyIri && (
                <button type="button" className="th-copy" data-testid="oql-col-copy-iri"
                  aria-label={`Copy the IRI of ${col}`} title={`Copy ${iri}`}
                  onClick={(e) => { e.stopPropagation(); onCopyIri(iri); }}
                  onKeyDown={(e) => e.stopPropagation()}>⧉</button>
              )}
              <span className="th-sort-icon" aria-hidden="true">{sortCol === i ? (sortAsc ? '↑' : '↓') : '⇅'}</span>
            </th>
          );
        })}</tr>
      </thead>
      <tbody>
        {sortedRows.map((row, ri) => (
          <tr key={ri}>
            {row.map((cell, ci) => (
              <td key={ci} className={cell === null ? 'cell-null' : undefined}>
                {cell === null ? '∅' : cell}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}
