import { Link } from 'react-router-dom';
import { docsUrl } from '@/lib/docsLinks';
import { formatRelative } from '@/lib/format';
import type { HistoryEntry } from '@/lib/workbenchStorage';
import type { QueryLang } from '@/lib/workbenchRun';

/**
 * The blank tab with a schema (audit §4.3 S2): up to four examples generated from the live catalog,
 * the last five history entries of this tier — a failed one marked as the History pane marks it, so
 * a query that did not run is not offered as one that did — and the cheat sheet; offered, never
 * written until picked. Without a promoted schema the result area shows the guide instead (`NoSchemaNotice`);
 * the editor and Run stay usable either way (the server answers NO_SCHEMA — `workbench-contract`
 * as a4 depends on it).
 */
export function StartFrom(props: {
  examples: Array<{ title: string; text: string }>;
  history: HistoryEntry[];
  lang: QueryLang;
  onPick: (text: string) => void;
  /** Open the visual builder, which writes OQL into a tab of its own. */
  onBuild: () => void;
}) {
  return (
    <div className="wb-start" data-testid="wb-start">
      {props.examples.length > 0 && (
        <div className="wb-start-sec">
          <h2 className="wb-start-h">Start from</h2>
          <ul>
            {props.examples.map((ex) => (
              <li key={ex.title}>
                <button type="button" className="wb-start-item" data-testid="wb-example" onClick={() => props.onPick(ex.text)}>
                  <span className="wb-start-title">{ex.title}</span>
                  <code className="wb-start-code">{ex.text}</code>
                </button>
              </li>
            ))}
          </ul>
          {props.lang === 'oql' && (
            <button type="button" className="wb-start-item" data-testid="wb-start-builder" onClick={props.onBuild}>
              <span className="wb-start-title">Build a query visually</span>
            </button>
          )}
        </div>
      )}
      {props.history.length > 0 && (
        <div className="wb-start-sec">
          <h2 className="wb-start-h">Recent</h2>
          <ul>
            {props.history.map((h, i) => (
              <li key={i}>
                <button type="button" className="wb-start-item" onClick={() => props.onPick(h.query)}
                  data-testid="wb-start-recent" data-status={h.status ?? undefined}>
                  <code className="wb-start-code">{h.label}</code>
                  <span className="wb-list-meta">
                    {h.status === 'error' && <span className="wb-start-failed">failed{h.error ? ` · ${h.error}` : ''} · </span>}
                    {formatRelative(h.ts)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p className="wb-side-hint">
        {props.lang === 'sql'
          ? 'SQL here reads source tables and int_ views, not data products.'
          : <>New to OQL? <a href={docsUrl('oql/cheat-sheet')} target="_blank" rel="noopener noreferrer">The cheat sheet</a> fits on one page.</>}
        {' '}<Link to="/datasets">Datasets</Link> shows what is registered.
      </p>
    </div>
  );
}
