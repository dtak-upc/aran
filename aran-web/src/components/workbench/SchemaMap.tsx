import { useMemo, useState } from 'react';
import type { QueryCatalog } from '@/services/types';
import { getCatalogData } from '@/lib/workbenchModel';
import { pathStatement, pathText, shortestPath } from '@/lib/schemaPath';
import { oqlName } from '@/lib/oqlFindings';
import type { QueryLang } from '@/lib/workbenchRun';
import { GraphCanvas } from './GraphCanvas';

/**
 * The schema panel's map (audit §4.3 S7; §6.3's LIST ⇄ GRAPH toggle): `GraphCanvas` over the
 * join properties OQL can use, self-joins drawn as labelled loops, a warning past
 * {@link MAP_CLASS_LIMIT} classes, and the path tool.
 *
 * The path tool: pick a class, then another — by clicking two nodes or with the two pickers, which
 * are the keyboard's way — and the shortest chain of join properties between them is previewed as
 * `FROM A -[p]-> X -[q]-> B`; it is written at the caret (one undoable edit) or opened in a new
 * tab (R2: a gesture from outside the editor never replaces what the user typed). Linear chains
 * only (lib/schemaPath.ts). Double-click (or Shift+Enter) on a node writes its name at the caret.
 *
 * It writes what the tab's tier reads, as the list does: in the SQL tier a class is its `int_` view
 * and a path — OQL's `-[p]->` — is not written into the SQL text at all; it opens as an OQL tab.
 */

/** Past this many classes a force layout is a hairball; the list is the better tool (§4.3 S7). */
export const MAP_CLASS_LIMIT = 30;

export function SchemaMap(props: {
  catalog: QueryCatalog | null;
  /** The tab's tier: what a name is written as, and whether a path can be written here at all. */
  lang?: QueryLang;
  /** Write at the editor's caret. */
  onInsert: (text: string) => void;
  /** Open a whole statement in a new tab. */
  onOpenTab: (title: string, text: string) => void;
}) {
  const data = useMemo(() => getCatalogData(props.catalog), [props.catalog]);
  const names = data.classes.map((c) => c.name);
  const sql = props.lang === 'sql';
  /** A class as the tab's tier names it: its int_ view in the SQL tier (SchemaList's rule). */
  const nameInTier = (name: string) =>
    (sql ? props.catalog?.classes.find((c) => c.name === name)?.intView : undefined) ?? oqlName(name);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');

  const path = from && to ? shortestPath(props.catalog, from, to) : null;
  const highlight = useMemo(() => {
    const classes: Record<string, boolean> = {};
    const edges: Record<string, boolean> = {};
    if (from) classes[from] = true;
    if (to) classes[to] = true;
    for (const h of path ?? []) {
      classes[h.from] = true;
      classes[h.to] = true;
      const e = data.edges.find((x) => x.name === h.property && ((x.from === h.from && x.to === h.to) || (x.from === h.to && x.to === h.from)));
      if (e?._key) edges[e._key] = true;
    }
    return { classes, edges };
  }, [from, to, path, data.edges]);

  /** A node click fills the first empty end, or starts over once both are set. */
  function pick(name: string) {
    if (!from || (from && to)) {
      setFrom(name);
      setTo('');
    } else if (name !== from) {
      setTo(name);
    }
  }

  const tooMany = names.length > MAP_CLASS_LIMIT;
  return (
    <div className="schema-map" data-testid="schema-map">
      {tooMany && (
        <p className="schema-map-warn" role="note" data-testid="schema-map-many">
          {names.length} classes is more than the map lays out readably — use the list, or the path tool below.
        </p>
      )}
      <div className="schema-map-canvas">
        {names.length === 0
          ? <p className="schema-dim">No classes to draw.</p>
          : (
            <GraphCanvas
              catalogData={data}
              highlight={highlight}
              selectedId={to || from || null}
              onNodeClick={pick}
              onNodeAdd={(name) => props.onInsert(nameInTier(name))}
            />
          )}
      </div>
      <fieldset className="schema-path" data-testid="schema-path">
        <legend>Path between two classes</legend>
        <div className="schema-path-pick">
          <label>
            <span>From</span>
            <select value={from} onChange={(e) => setFrom(e.target.value)} data-testid="schema-path-from">
              <option value="">— class —</option>
              {names.map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label>
            <span>To</span>
            <select value={to} onChange={(e) => setTo(e.target.value)} data-testid="schema-path-to">
              <option value="">— class —</option>
              {names.filter((n) => n !== from).map((n) => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
        </div>
        <div aria-live="polite">
          {!from || !to ? (
            <p className="schema-dim">Click two classes on the map, or pick them here.</p>
          ) : path ? (
            <>
              <code className="schema-path-preview" data-testid="schema-path-preview">FROM {pathText(path)}</code>
              <div className="schema-path-actions">
                <button type="button" className="btn btn-ghost sm" data-testid="schema-path-insert"
                  disabled={sql}
                  title={sql
                    ? 'A path is OQL; the SQL tier joins by column — open it in a new OQL tab instead'
                    : "Write the path at the editor's caret — one edit you can undo"}
                  onClick={() => props.onInsert(pathText(path))}>Insert at caret</button>
                <button type="button" className="btn btn-ghost sm" data-testid="schema-path-new-tab"
                  title="Open SELECT … FROM this path in a new OQL tab — the tab you are in is left as it is"
                  onClick={() => props.onOpenTab(`${from} to ${to}`, pathStatement(path))}>{sql ? 'Open in a new OQL tab' : 'Open in a new tab'}</button>
              </div>
            </>
          ) : (
            <p className="schema-dim" data-testid="schema-path-none">
              No chain of join properties links {from} to {to}. Align a join between them (or through a third class) and compile.
            </p>
          )}
        </div>
      </fieldset>
    </div>
  );
}
