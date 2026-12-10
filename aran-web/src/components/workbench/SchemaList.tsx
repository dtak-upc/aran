import { useMemo, useState } from 'react';
import type { CatalogClass, CatalogJoinProperty, CatalogObjectProperty, QueryCatalog } from '@/services/types';
import type { QueryLang } from '@/lib/workbenchRun';
import { oqlName } from '@/lib/oqlFindings';
import { accessLabel } from '@/lib/sourcesRead';
import { joinTierNote } from '@/lib/joinTier';
import { formatCompact } from '@/lib/format';
import { catalogProperties, type CatalogProperty } from '@/lib/catalogClass';
import { PRODUCTS_NOT_IN_SQL_TAB } from '@/lib/queryFailure';

/**
 * The schema panel's list (audit §4.3 S7, J5-F20, J4-P4): one filter over classes, properties and
 * relations; class rows that expand to their typed properties, an estimate that says it is one and
 * where it comes from, their sources by dataset name with the default access, the enforced
 * constraints, and the IRIs with copy; relations tagged by trust tier; object properties listed as
 * "not joinable in OQL"; the source tables in the SQL tier.
 *
 * ALWAYS MOUNTED — the map hides it, never unmounts it: the e2e page object reads
 * `catalog-class-<name>` and `catalog-rel-<name>` (with `data-from`/`data-to`) with `evaluateAll`,
 * whichever view is showing (`WorkbenchPage.catalogClassNames()`, `catalogRelationships()`). So no
 * other element here may carry an id starting `catalog-class-` — the scan would count it.
 *
 * No key glyph and no `n..1`: nothing in the catalog is verified-unique, and an accepted join is a
 * hypothesis until its tier says otherwise. Clicking a name writes it at the editor's caret — one
 * undoable edit; nothing here rewrites the editor (R2).
 */

interface SourceTable {
  name: string;
  datasetId: string;
  columns: string[];
}

interface Props {
  catalog: QueryCatalog | null;
  lang: QueryLang;
  /** The sources tier's tables — shown in the SQL tier, the names a statement types there. */
  sourceTables?: SourceTable[];
  /** Write at the editor's caret. */
  onInsert: (text: string) => void;
  /** Copy, with the shell's "copied only once it was" feedback (J5-F17). */
  onCopy: (text: string, what: string) => void;
}

/** "~84 est." — an estimate says so (R5). Zero is "no estimate", never "0 rows". */
function estimate(n: number): string {
  if (!n) return 'no estimate';
  return `~${formatCompact(n)} est.`;
}

function estimateTitle(cls: CatalogClass): string {
  if (!cls.rowCount) return 'No estimate: none of this class\'s sources has a column profile yet. Profiling a dataset gives one.';
  const live = cls.sources.some((s) => s.access === 'FEDERATED');
  return `An estimate, not a count: the column profiles of ${cls.sources.length} source${cls.sources.length === 1 ? '' : 's'}`
    + `${live ? ' (a live source\'s from its own statistics or a live profile)' : ''}, summed. A query's own count is the only exact number.`;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

const matches = (q: string, ...xs: Array<string | null | undefined>) => xs.some((x) => !!x && x.toLowerCase().includes(q));

export function SchemaList(props: Props) {
  const [q, setQ] = useState('');
  const [open, setOpen] = useState<Set<string>>(() => new Set());
  const catalog = props.catalog && !props.catalog.empty ? props.catalog : null;
  const needle = q.trim().toLowerCase();
  const sql = props.lang === 'sql';

  const classes = useMemo(() => (catalog?.classes ?? []).map((c) => ({ cls: c, props: catalogProperties(c) })), [catalog]);
  const shown = classes
    .map(({ cls, props: ps }) => {
      if (!needle || matches(needle, cls.name)) return { cls, props: ps, hits: null as Set<string> | null };
      const hits = new Set(ps.filter((p) => matches(needle, p.name)).map((p) => p.name));
      return hits.size > 0 ? { cls, props: ps, hits } : null;
    })
    .filter((x): x is { cls: CatalogClass; props: CatalogProperty[]; hits: Set<string> | null } => x !== null);
  const joins = (catalog?.joinProperties ?? []).filter((j) => !needle || matches(needle, j.name, j.leftClass, j.rightClass));
  const objects = (catalog?.objectProperties ?? []).filter((o) => !needle || matches(needle, o.name, o.domainClass, o.rangeClass));
  const tables = (sql ? props.sourceTables ?? [] : [])
    .filter((t) => !needle || matches(needle, t.name, ...t.columns));

  function toggle(name: string) {
    setOpen((s) => {
      const next = new Set(s);
      if (next.has(name)) next.delete(name);
      else next.add(name);
      return next;
    });
  }

  const insertClass = (cls: CatalogClass) => props.onInsert(sql ? cls.intView : oqlName(cls.name));
  // In the SQL tier an int_ view's columns are the full property IRIs, quoted.
  const insertProperty = (cls: CatalogClass, p: CatalogProperty) =>
    props.onInsert(sql ? `"${p.global.replace(/"/g, '""')}"` : `${oqlName(cls.name)}.${oqlName(p.name)}`);

  const total = (catalog?.classes.length ?? 0);
  return (
    <section className="schema-list" aria-label="Schema list" data-testid="schema-list">
      <div className="catalog-search">
        <span className="search-i" aria-hidden="true">⌕</span>
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter classes, properties, relations…"
          aria-label="Filter classes, properties and relations" data-testid="schema-filter" />
      </div>
      <p className="schema-counts" aria-live="polite">
        {needle
          ? `${shown.length} of ${total} classes · ${joins.length} join${joins.length === 1 ? '' : 's'} · ${objects.length} object propert${objects.length === 1 ? 'y' : 'ies'} match`
          : `${total} class${total === 1 ? '' : 'es'} · ${plural(catalog?.joinProperties.length ?? 0, 'join', 'joins')} · ${plural(catalog?.objectProperties.length ?? 0, 'object property', 'object properties')}`}
      </p>

      {sql && (
        <div className="cat-sec">
          <h2 className="cat-sec-h">Source tables — what a SQL statement here types</h2>
          {tables.length === 0 && <p className="schema-dim">{needle ? 'No source table matches.' : 'No source tables.'}</p>}
          {tables.map((t) => (
            <div key={t.name} className="cat-rel" data-testid={`catalog-source-${t.name}`}>
              <button type="button" className="schema-name ochip ochip-src" title={`Write ${t.name} at the caret`}
                onClick={() => props.onInsert(t.name)}>{t.name}</button>
              <span className="cat-rel-path">{t.columns.join(', ')}</span>
            </div>
          ))}
        </div>
      )}

      <div className="cat-sec">
        <h2 className="cat-sec-h">Integrated classes{sql ? ' — as int_ views' : ''}</h2>
        {shown.length === 0 && <p className="schema-dim">{needle ? 'No class or property matches.' : 'No classes.'}</p>}
        {sql && <p className="schema-dim">{PRODUCTS_NOT_IN_SQL_TAB}</p>}
        <ul className="schema-classes">
          {shown.map(({ cls, props: ps, hits }) => {
            const expanded = open.has(cls.name) || hits !== null;
            const detailId = `schema-class-${cls.name.replace(/[^A-Za-z0-9_-]/g, '_')}`;
            return (
              <li key={cls.iri} className={`schema-class${expanded ? ' is-open' : ''}`}>
                <div className="schema-class-row">
                  <button type="button" className="cat-item" data-testid={`catalog-class-${cls.name}`}
                    aria-expanded={expanded} aria-controls={detailId}
                    onClick={() => toggle(cls.name)}
                    onDoubleClick={() => insertClass(cls)}>
                    <span className="cat-chev" aria-hidden="true">{expanded ? '▾' : '›'}</span>
                    <span className="ochip ochip-int">{sql ? cls.intView : cls.name}</span>
                    <span className="cat-rows" title={estimateTitle(cls)}>{estimate(cls.rowCount)}</span>
                    <span className="cat-count">{cls.sources.length} src</span>
                  </button>
                  <button type="button" className="schema-insert" data-testid="schema-insert-class" data-name={cls.name}
                    aria-label={`Write ${sql ? cls.intView : cls.name} at the caret`} title={`Write ${sql ? cls.intView : oqlName(cls.name)} at the caret`}
                    onClick={() => insertClass(cls)}>⤓</button>
                </div>
                {expanded && (
                  <div id={detailId} className="schema-class-detail" data-testid="schema-class-detail">
                    <ul className="schema-props" aria-label={`Properties of ${cls.name}`}>
                      {ps.filter((p) => !hits || hits.has(p.name)).map((p) => (
                        <li key={p.name} className="schema-prop" data-testid="schema-prop" data-name={p.name}>
                          <button type="button" className="schema-name" title={`Write ${sql ? `"${p.global}"` : `${oqlName(cls.name)}.${oqlName(p.name)}`} at the caret`}
                            onClick={() => insertProperty(cls, p)}>{p.name}</button>
                          {p.sqlType
                            ? <span className="schema-type">{p.sqlType}</span>
                            : <span className="schema-type is-unknown"
                                title="The type is not known, so compare it only with = != IS NULL IS NOT NULL — an ordering comparison may be refused or compare as text">type unknown</span>}
                          <button type="button" className="schema-copy" aria-label={`Copy the IRI of ${p.name}`}
                            title={`${p.global}\nsource: ${p.sources.join(', ')}`}
                            onClick={() => props.onCopy(p.global, `the IRI of ${p.name}`)}>⧉</button>
                        </li>
                      ))}
                    </ul>
                    <dl className="schema-facts">
                      <dt>Sources</dt>
                      <dd>
                        <ul>
                          {cls.sources.map((s) => (
                            <li key={s.datasetId} data-testid="schema-source" data-dataset={s.datasetName ?? s.datasetId}>
                              <span className="schema-ds">{s.datasetName ?? s.datasetId}</span>
                              {s.access && (
                                <span className={`src-chip is-${accessLabel(s.access).toLowerCase()}`}
                                  title={s.dualAccess ? 'Read this way unless a query\'s placement chooses the other path — Sources read says which' : 'How queries read this source'}>
                                  {accessLabel(s.access)}{s.dualAccess ? ' by default' : ''}
                                </span>
                              )}
                              <span className="schema-dim" title="An estimate from this source's column profiles">{estimate(s.rowCount)}</span>
                            </li>
                          ))}
                        </ul>
                      </dd>
                      {cls.enforcedConstraintCount > 0 && (
                        <>
                          <dt>Constraints</dt>
                          <dd title="Rows the enforced denial constraints do not pass (they break one, or a NULL leaves it undecided) are filtered out of every query and kept in the quarantine view">
                            {cls.enforcedConstraintCount} enforced — rows that do not pass go to {cls.intView.replace(/^int_/, 'q_')}
                          </dd>
                        </>
                      )}
                      <dt>IRI</dt>
                      <dd className="schema-iri">
                        <code>{cls.iri}</code>
                        <button type="button" className="schema-copy" aria-label={`Copy the IRI of ${cls.name}`}
                          onClick={() => props.onCopy(cls.iri, `the IRI of ${cls.name}`)}>⧉</button>
                      </dd>
                    </dl>
                    {/* Where the retired Mappings tab's facts live now (J5-F6): each global property,
                        the column its int_ view carries, and the source property it reads. */}
                    <details className="schema-mappings" data-testid="schema-mappings">
                      <summary>Mappings — global and source IRIs</summary>
                      {cls.sources.map((s) => (
                        <div key={s.datasetId} className="schema-mapping-src">
                          <h3 className="schema-mapping-h">{s.datasetName ?? s.datasetId}</h3>
                          <ul>
                            {s.columns.map((c) => (
                              <li key={c.global}>
                                <span className="schema-mapping-name">{c.globalName}</span>
                                <code title="The global property IRI — the column's name in the int_ view">{c.global}</code>
                                <button type="button" className="schema-copy" aria-label={`Copy the global IRI of ${c.globalName}`}
                                  onClick={() => props.onCopy(c.global, `the IRI of ${c.globalName}`)}>⧉</button>
                                <span className="schema-dim" aria-hidden="true">←</span>
                                <code title={`The source property ${s.datasetName ?? s.datasetId} reads`}>{c.source}</code>
                                <button type="button" className="schema-copy" aria-label={`Copy the source IRI of ${c.globalName} in ${s.datasetName ?? s.datasetId}`}
                                  onClick={() => props.onCopy(c.source, `the source IRI of ${c.globalName}`)}>⧉</button>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </details>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>

      <div className="cat-sec">
        <h2 className="cat-sec-h">Relations — join properties</h2>
        {joins.length === 0 && <p className="schema-dim">{needle ? 'No relation matches.' : 'No join properties: OQL has nothing to join over yet.'}</p>}
        {joins.map((j) => <JoinRow key={j.iri} join={j} lang={props.lang} onInsert={props.onInsert} />)}
      </div>

      {(catalog?.objectProperties.length ?? 0) > 0 && (
        <div className="cat-sec">
          <h2 className="cat-sec-h">Object properties — not joinable in OQL</h2>
          <p className="schema-dim">OQL joins over join properties only; these are listed so the model is complete.</p>
          {objects.map((o) => <ObjectRow key={o.iri} prop={o} />)}
        </div>
      )}
    </section>
  );
}

function JoinRow({ join: j, lang, onInsert }: { join: CatalogJoinProperty; lang: QueryLang; onInsert: (t: string) => void }) {
  const self = j.leftClass === j.rightClass;
  const tier = j.tier;
  const note = self ? 'A self-join: OQL refuses a class joined to itself.' : joinTierNote(tier) ?? 'Trust tier not reported.';
  return (
    <div className={`cat-rel schema-rel${tier === 'HYPOTHESIS' ? ' is-hypothesis' : ''}`}
      data-testid={`catalog-rel-${j.name}`} data-from={j.leftClass} data-to={j.rightClass} data-tier={tier ?? undefined}>
      <button type="button" className="schema-name ochip ochip-obj"
        disabled={lang !== 'oql' || self}
        title={lang !== 'oql' ? 'A join property is OQL; the SQL tier joins by column' : self ? note : `Write -[${j.name}]-> ${j.rightClass} at the caret`}
        onClick={() => onInsert(`-[${oqlName(j.name)}]-> ${oqlName(j.rightClass)}`)}>{j.name}</button>
      <span className="cat-rel-path">{j.leftClass} → {j.rightClass}</span>
      {tier && <span className={`schema-tier is-${tier.toLowerCase()}`} title={note}>{tier.toLowerCase()}</span>}
      <span className="schema-note">{self ? 'OQL refuses self-joins' : tier === 'HYPOTHESIS' ? 'joins on it can multiply rows' : j.fkClass ? `to-one from ${j.fkClass}; the other direction can multiply rows` : ''}</span>
    </div>
  );
}

function ObjectRow({ prop: o }: { prop: CatalogObjectProperty }) {
  return (
    <div className="cat-rel schema-rel is-object" data-testid={`catalog-rel-${o.name}`} data-from={o.domainClass} data-to={o.rangeClass}
      data-kind="object">
      <span className="ochip ochip-obj">{o.name}</span>
      <span className="cat-rel-path">{o.domainClass} → {o.rangeClass}</span>
      <span className="schema-note">not joinable in OQL</span>
    </div>
  );
}
