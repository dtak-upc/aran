import { useState } from 'react';
import type { QueryCatalog } from '@/services/types';
import type { QueryLang } from '@/lib/workbenchRun';
import type { SchemaProject } from '@/stores/projectsStore';
import { shortcut } from '@/lib/shortcuts';
import type { CheckState } from './useCheckOql';
import type { CursorInfo } from './WorksheetEditor';

/**
 * The editor's status bar (audit §4.3 S1, S3): what check-oql said about the text, the typed
 * output columns and the datasets the query reads, the caret, and the shortcuts as this platform
 * presses them.
 *
 * check-oql's findings are listed here under `oql-diagnostic` — never `oql-error`, which is a
 * Run's or an Explain's failure (§4.5) — each with its location as a button that moves the caret,
 * and its did-you-mean replacements as buttons, so both are reachable from the keyboard (the
 * squiggle's tooltip is a pointer affordance). A green check says the names and shape were
 * checked, never that the query will run: check-oql never optimizes and never executes.
 */

export const CHECK_SUMMARY_ID = 'wb-check-summary';

function datasetNames(catalog: QueryCatalog | null, ids: string[]): string[] {
  const names = new Map<string, string>();
  for (const cls of catalog?.classes ?? []) {
    for (const s of cls.sources) names.set(s.datasetId, s.datasetName ?? s.datasetId);
  }
  return [...new Set(ids.map((id) => names.get(id) ?? id))];
}

export function WorkbenchStatusBar(props: {
  check: CheckState;
  lang: QueryLang;
  cursor: CursorInfo;
  catalog: QueryCatalog | null;
  /** Where the workbench's project stands: with none chosen there is no catalog to check against,
   *  and "no schema is promoted" sent people back to Alignments to integrate again. */
  schemaProject?: SchemaProject['state'];
  onLocate: (from: number, to: number) => void;
  onFix: (from: number, to: number, insert: string) => void;
  apple?: boolean;
}) {
  const { check } = props;
  const key = (k: Parameters<typeof shortcut>[0]) => shortcut(k, props.apple);

  let summary: string;
  let tone = 'muted';
  switch (check.status) {
    case 'off':
      summary = props.lang === 'sql'
        ? 'SQL is not checked before Run — the engine decides'
        : props.schemaProject === 'unchosen' ? 'Not checked: choose a project first. Each project has a schema of its own.'
        : props.schemaProject === 'none' ? 'Not checked: you have no project yet.'
        : props.schemaProject === 'loading' ? 'Not checked: reading your projects…'
        : props.schemaProject === 'error' ? 'Not checked: your projects could not be read.'
        : 'Not checked — no schema is promoted';
      break;
    case 'idle':
      summary = 'Write a query, or pick a name from Schema';
      break;
    case 'pending':
      summary = 'Checking names…';
      break;
    case 'ok':
      tone = 'ok';
      summary = '✓ Names and shape checked';
      break;
    case 'refused':
      tone = 'error';
      summary = check.findings.length === 1 || check.findings.length === 0 ? '1 problem' : `${check.findings.length} problems`;
      break;
    case 'unavailable':
      summary = `Could not check: ${check.failure.message} Run still sends the text.`;
      break;
  }

  /**
   * What the polite live region says: an answer, and only one that differs from the last it said
   * (the status, and how many problems). Emptying it while a check is pending and refilling it on
   * every answer made a screen reader repeat "✓ Names and shape checked" after each pause in
   * typing. "Checking names…" is never announced at all; it is shown, and it describes the editor.
   */
  const announceKey = check.status === 'pending'
    ? null
    : `${check.status}:${check.status === 'refused' ? check.findings.length : 0}`;
  const [announced, setAnnounced] = useState<{ key: string | null; text: string }>({ key: null, text: '' });
  if (announceKey !== null && announceKey !== announced.key) setAnnounced({ key: announceKey, text: summary });

  const columns = check.status === 'ok' ? check.check.columns : [];
  const datasets = check.status === 'ok' ? datasetNames(props.catalog, check.check.datasetIds) : [];
  const cursor = props.cursor;

  return (
    <footer className="wb-status" aria-label="Editor status">
      <span className={`wb-status-check is-${tone}`} id={CHECK_SUMMARY_ID} data-testid="wb-check" data-status={check.status}>
        {summary}
      </span>
      <span className="sr-only" aria-live="polite" data-testid="wb-check-announce">{announced.text}</span>
      {check.status === 'refused' && (
        <ul className="wb-diag-list" data-testid="oql-diagnostic" aria-label="Problems check-oql found">
          {(check.findings.length > 0 ? check.findings : [null]).map((f, i) => (
            <li key={i} className="wb-diag">
              {f && f.line !== null ? (
                <button type="button" className="wb-link" onClick={() => props.onLocate(f.from, f.to)}
                  title="Move the caret here">line {f.line}, column {f.column}</button>
              ) : null}
              <span className="wb-diag-msg">{f ? f.message : check.failure.message}</span>
              {f && f.fixes.length > 0 && (
                <span className="wb-diag-fixes">
                  <span className="wb-status-dim">did you mean</span>
                  {f.fixes.map((fix) => (
                    <button key={fix.label} type="button" className="wb-chip"
                      onClick={() => props.onFix(f.from, f.to, fix.insert)}>{fix.label}</button>
                  ))}
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
      {columns.length > 0 && (
        <span className="wb-status-cols" data-testid="wb-check-columns"
          title="The output columns as the planner types them — checked, not run">
          {columns.length} column{columns.length === 1 ? '' : 's'}: {columns.map((c) => `${c.name} ${c.typeName}`).join(', ')}
        </span>
      )}
      {datasets.length > 0 && (
        <span className="wb-status-cols" data-testid="wb-check-datasets">reads {datasets.join(', ')}</span>
      )}
      <span className="wb-status-spacer" />
      <span className="wb-status-pos" data-testid="wb-cursor">
        Ln {cursor.line}, Col {cursor.column}{cursor.selected > 0 ? ` (${cursor.selected} selected)` : ''}
      </span>
      <span className="wb-status-keys">
        {key('run')} run · {key('runStatement')} statement · {key('explain')} explain{props.lang === 'oql' ? ` · ${key('suggest')} suggest` : ''}
      </span>
    </footer>
  );
}
