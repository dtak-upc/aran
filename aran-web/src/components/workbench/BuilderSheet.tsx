import React, { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { Dialog } from '@/components/ui/Dialog';
import type { QueryCatalog } from '@/services/types';
import type { ConfirmRequest } from '@/lib/confirm';
import {
  AGG_FNS, buildOql, filterGroups, havingOptions, hopOptions, insertIntoGroup, isNumericType, literalProblem, opsForType,
  orderOptions, nonNumericAggregates, pruneBuild, removeFromGroup, whyNoHops,
  type AggFn, type BuildState, type HavingClause, type HopOption, type MappedEdge, type OrderClause, type Predicate,
  type WorkbenchClass,
} from '@/lib/workbenchModel';
import { JOIN_TIER_SHORT } from '@/lib/joinTier';

/**
 * The visual builder (audit §4.3 S8, UI Tier B3): a 560 px sheet that writes OQL into a tab of its
 * own. It never reads the editor — there is no TypeScript OQL parser (D6) — and never writes over
 * text the user typed (R2): it inserts a NEW tab, and may update that tab only while nobody has
 * typed there; the view then offers Undo for ten seconds (§6.3's pill).
 *
 * What it writes is what the planner accepts, and nothing it does not: a FROM path of join
 * properties only (either direction, never a self-join or a class twice), WHERE as OR-groups said
 * in words (AND binds tighter, J5-F8), `COUNT(*) AS n` as an output, HAVING only once an aggregate
 * exists (J5-F2), ORDER BY over outputs and aliases only (J5-F9), literals typed from the catalog
 * and escaped, non-identifiers quoted — and no LIMIT (the server pages; a written LIMIT capped every
 * export and product built from it, inventory #1). Each blocked step says why, where it is blocked.
 *
 * Form controls rather than the graph the builder used to carry: every step is reachable from the
 * keyboard and read by a screen reader (WCAG 2.1.1), and the schema map stays one click away in
 * the side panel. Snowsight's and BigQuery's query builders are forms for the same reason.
 */

type Build = Required<BuildState>;

const EMPTY: Build = {
  from: '', classes: {}, fields: {}, joins: [], filters: [], orders: [], distinct: false, aggregates: {}, having: [], countAll: false,
};

const HAVING_OPS = ['=', '!=', '<', '>', '<=', '>='];
const NEEDS_NO_VALUE = new Set(['IS NULL', 'IS NOT NULL']);

/** What a build holds beyond its starting class, in words — what changing that class would clear. */
function builtFrom(b: Build): string[] {
  const out: string[] = [];
  if (b.joins.length > 0) out.push(b.joins.length === 1 ? '1 join' : `${b.joins.length} joins`);
  const cols = Object.keys(b.fields).length;
  if (cols > 0) out.push(cols === 1 ? '1 ticked column' : `${cols} ticked columns`);
  if (b.countAll) out.push('the row count');
  if (b.distinct) out.push('distinct rows');
  if (b.filters.length > 0) out.push(b.filters.length === 1 ? '1 WHERE condition' : `${b.filters.length} WHERE conditions`);
  if (b.having.length > 0) out.push(b.having.length === 1 ? '1 HAVING condition' : `${b.having.length} HAVING conditions`);
  if (b.orders.length > 0) out.push(b.orders.length === 1 ? '1 sort' : `${b.orders.length} sorts`);
  return out;
}

function clone(b: Build): Build {
  return {
    from: b.from, classes: { ...b.classes }, fields: { ...b.fields }, joins: [...b.joins], filters: [...b.filters],
    orders: [...b.orders], distinct: b.distinct, aggregates: { ...b.aggregates }, having: [...b.having], countAll: b.countAll,
  };
}

let seq = 0;
const nextId = (p: string) => `${p}${++seq}`;

/**
 * Where focus goes once the next render is on screen. An add or a remove unmounts or disables the
 * control that had focus (the "+ add join" button disables, a draft row goes), and focus would
 * fall to <body> inside a modal sheet, leaving a keyboard or screen-reader user nowhere (WCAG
 * 2.4.3). `pick` runs after the commit, so it finds what the render left: the first it names that
 * still exists takes focus.
 */
function useFocusAfterRender(): (pick: () => HTMLElement | null | undefined) => void {
  const next = useRef<(() => HTMLElement | null | undefined) | null>(null);
  useLayoutEffect(() => {
    const pick = next.current;
    if (!pick) return;
    next.current = null;
    pick()?.focus();
  });
  return (pick) => { next.current = pick; };
}

const inside = (box: RefObject<HTMLElement | null>, selector: string) =>
  box.current?.querySelector<HTMLElement>(selector) ?? null;

/**
 * The input a literal of this type is typed into: the browser's own pickers where they fit.
 *
 * A number is typed into a text field with a numeric keyboard, never `type=number`: a browser
 * blanks what a number field cannot read (`+5` in Chromium), so the note under it said "Give a
 * value." about a field that visibly held one. As text, the field holds what was typed and the
 * literal check (`literalProblem`) says what is wrong with it — plain digits, a whole number.
 */
function inputType(type: string): string {
  if (type === 'date') return 'date';
  if (type === 'datetime') return 'datetime-local';
  return 'text';
}

const orderLabel = (o: OrderClause) => o.alias ?? `${o.cls}.${o.field}`;

export function BuilderSheet(props: {
  open: boolean;
  onClose: () => void;
  /** Null while the schema loads, or when it could not be loaded (`catalogError` says which). */
  catalog: QueryCatalog | null;
  catalogData: { classes: WorkbenchClass[]; edges: MappedEdge[]; classByName: Record<string, WorkbenchClass> };
  /** Why the schema could not be loaded — a failure, never shown as "nothing promoted". */
  catalogError?: string | null;
  onRetryCatalog?: () => void;
  /**
   * The workbench's one confirmation (ConfirmDialog): starting from another class discards the
   * joins, columns and clauses built so far, so the sheet asks first, naming them.
   */
  confirm: (request: ConfirmRequest) => Promise<boolean>;
  /** Open the builder's query in a new tab. */
  onInsert: (oql: string) => void;
  /**
   * The tab this builder may still update — it wrote it and nobody has typed there — by its place
   * in the strip ("Update tab 3"), or null.
   */
  target: { title: string; position: number } | null;
  /** Why the builder's last tab can no longer be updated, when it cannot (it was typed into). */
  detached: string | null;
  onUpdate: (oql: string) => void;
}) {
  const { catalogData } = props;
  const [build, setBuild] = useState<Build>(EMPTY);
  const path = useMemo(() => (build.from ? [build.from, ...build.joins.map((j) => j.to)] : []), [build.from, build.joins]);
  const oql = useMemo(() => buildOql(build), [build]);
  const hops = useMemo(() => hopOptions(props.catalog, path), [props.catalog, path]);
  const blockedHops = useMemo(() => whyNoHops(props.catalog, path), [props.catalog, path]);
  const outputs = orderOptions(build, catalogData);
  const aggs = havingOptions(build, catalogData);
  const unComparable = nonNumericAggregates(build, catalogData);
  const focusAfter = useFocusAfterRender();
  const joinsBox = useRef<HTMLElement>(null);
  const joinSelect = useRef<HTMLSelectElement>(null);
  const orderSelect = useRef<HTMLSelectElement>(null);
  const havingBox = useRef<HTMLElement>(null);

  function change(fn: (nb: Build) => void) {
    setBuild((b) => {
      const nb = clone(b);
      fn(nb);
      return pruneBuild(nb, catalogData);
    });
  }

  function startFrom(name: string) {
    // A new starting class is a new query: the path, columns and clauses all named the old one.
    setBuild(name ? { ...EMPTY, from: name, classes: { [name]: true } } : EMPTY);
  }

  /**
   * Another starting class discards what was built from the old one, so with anything built the
   * sheet asks first and names it. A select fires `change` on every arrow key while closed
   * (Chromium on Windows and Linux): without the question, browsing the list wiped the build.
   */
  async function chooseFrom(name: string) {
    if (name === build.from) return;
    const lost = builtFrom(build);
    if (lost.length > 0) {
      const ok = await props.confirm({
        title: name ? `Start from ${name} instead?` : 'Clear the builder?',
        body: `What is built from ${build.from} goes with it — a new starting class is a new query.`,
        consequences: [
          `Cleared: ${lost.join(', ')}.`,
          'Tabs the builder already wrote keep their text.',
        ],
        confirmLabel: name ? `Start from ${name}` : 'Clear the builder',
        tone: 'danger',
        testId: 'wb-builder-from-confirm',
      });
      if (!ok) return;
    }
    startFrom(name);
  }

  // Picking a join or a sort is not adding it: arrowing through a closed select fires `change`
  // per key, which added one hop per keypress. The button beside each applies the pick.
  const [hopPick, setHopPick] = useState('');
  const [orderPick, setOrderPick] = useState('');
  const pickedHop = hops.find((h) => h.key === hopPick) ?? null;
  const sortable = outputs.filter((o) => !build.orders.some((x) => orderLabel(x) === o.label));
  const pickedOrder = sortable.find((o) => o.label === orderPick) ?? null;

  function addHop(h: HopOption) {
    change((nb) => {
      nb.joins.push({ name: h.property, from: h.from, to: h.to, _key: h.key });
      nb.classes[h.to] = true;
    });
  }

  /** Remove a hop and everything that hangs off the class it added. */
  function removeHop(key: string) {
    change((nb) => {
      const gone = new Set<string>();
      const idx = nb.joins.findIndex((j) => j._key === key);
      if (idx < 0) return;
      gone.add(nb.joins[idx].to);
      nb.joins = nb.joins.filter((j, i) => {
        if (i < idx) return true;
        if (i === idx || gone.has(j.from)) { gone.add(j.to); return false; }
        return true;
      });
      const mine = (fk: string | null) => !!fk && gone.has(fk.slice(0, fk.indexOf('.')));
      for (const c of gone) delete nb.classes[c];
      for (const fk of Object.keys(nb.fields)) if (mine(fk)) delete nb.fields[fk];
      for (const fk of Object.keys(nb.aggregates)) if (mine(fk)) delete nb.aggregates[fk];
      nb.filters = removeWhere(nb.filters, (f) => gone.has(f.cls));
      nb.having = nb.having.filter((h) => !mine(h.field));
    });
  }

  const fieldsOf = (cls: string) => catalogData.classByName[cls]?.fields ?? [];
  const allFields = path.flatMap((cls) => fieldsOf(cls).map((f) => ({ cls, ...f })));

  return (
    <Dialog open={props.open} onClose={props.onClose} label="Visual builder" variant="sheet"
      maxWidth="max-w-[560px]" testId="wb-builder" className="wb-builder">
      <div className="wb-builder-head">
        <span className="wb-builder-title">Visual builder</span>
        <span className="wb-builder-sub">
          Pick a class, the joins, the columns and the clauses; the query opens in its own tab. Your typed tabs are never rewritten.
        </span>
        <button type="button" className="btn btn-ghost sm" onClick={props.onClose} aria-label="Close the builder">×</button>
      </div>
      <div className="wb-builder-body">
        {!props.catalog && props.catalogError ? (
          // A failure is said as one, with the way out — never as "nothing is promoted".
          <div className="wb-builder-blocked" role="alert" data-testid="wb-builder-schema-error">
            <span>The schema could not be loaded, so there is nothing to build from yet: {props.catalogError}</span>
            {props.onRetryCatalog && (
              <button type="button" className="btn btn-ghost sm" onClick={props.onRetryCatalog}>↻ retry</button>
            )}
          </div>
        ) : !props.catalog ? (
          <p className="wb-builder-blocked" role="status" data-testid="wb-builder-loading">Loading the schema…</p>
        ) : catalogData.classes.length === 0 ? (
          <p className="wb-builder-blocked" role="status" data-testid="wb-builder-no-schema">
            No classes to build from — nothing is promoted yet. Align and compile your sources, then promote a version.
          </p>
        ) : (
          <>
            <Section title="From" hint="The class each row of the answer starts at.">
              <select data-testid="wb-builder-from" aria-label="Start from class" className="fb-sel wb-builder-wide"
                value={build.from} onChange={(e) => void chooseFrom(e.target.value)}>
                <option value="">— pick a class —</option>
                {catalogData.classes.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
              </select>
            </Section>

            {build.from && (
              <>
                <Section title="Joins" hint="Each join adds a class through a join property — OQL's path, written -[property]->."
                  ref={joinsBox}>
                  {build.joins.length > 0 && (
                    <ul className="wb-builder-hops" data-testid="wb-builder-hops">
                      {build.joins.map((j) => {
                        const tier = props.catalog?.joinProperties.find((p) => p.name === j.name)?.tier ?? null;
                        return (
                          <li key={j._key} className="wb-builder-hop" data-testid="wb-builder-hop">
                            <code>{j.from} -[{j.name}]-&gt; {j.to}</code>
                            {tier && <span className={`wb-builder-tier is-${tier.toLowerCase()}`}>{JOIN_TIER_SHORT[tier] ?? tier}</span>}
                            <button type="button" className="fb-chip-x" aria-label={`Remove the join to ${j.to}`}
                              onClick={() => {
                                removeHop(j._key as string);
                                focusAfter(() => joinSelect.current ?? inside(joinsBox, '.wb-builder-sec-h'));
                              }}>×</button>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                  {hops.length > 0 ? (
                    <div className="wb-builder-pick">
                      <select ref={joinSelect} data-testid="wb-builder-join" aria-label="Join another class" className="fb-sel wb-builder-wide"
                        value={pickedHop ? pickedHop.key : ''} onChange={(e) => setHopPick(e.target.value)}>
                        <option value="">— pick a join —</option>
                        {hops.map((h) => (
                          <option key={h.key} value={h.key}>
                            {h.from} -[{h.property}]-&gt; {h.to}{h.tier === 'HYPOTHESIS' ? ' (hypothesis — can multiply rows)' : ''}
                          </option>
                        ))}
                      </select>
                      <button type="button" className="btn btn-ghost sm" data-testid="wb-builder-add-join" disabled={!pickedHop}
                        title={pickedHop ? undefined : 'Pick a join first'}
                        onClick={() => {
                          if (!pickedHop) return;
                          addHop(pickedHop);
                          setHopPick('');
                          // Back to the picker for the next join; when none is left, to the join just added.
                          focusAfter(() => joinSelect.current
                            ?? inside(joinsBox, '[data-testid="wb-builder-hop"]:last-child .fb-chip-x')
                            ?? inside(joinsBox, '.wb-builder-sec-h'));
                        }}>+ add join</button>
                    </div>
                  ) : blockedHops ? (
                    <p className="wb-builder-blocked" data-testid="wb-builder-join-blocked">{blockedHops}</p>
                  ) : null}
                </Section>

                <Section title="Columns" hint="Tick the columns to return; none ticked returns every column of the class.">
                  {path.map((cls) => (
                    <fieldset key={cls} className="wb-builder-fields">
                      <legend>{cls}</legend>
                      {fieldsOf(cls).map((f) => {
                        const fk = `${cls}.${f.name}`;
                        const picked = !!build.fields[fk];
                        return (
                          <div key={fk} className="wb-builder-field">
                            <label>
                              <input type="checkbox" data-testid={`wb-builder-field-${fk}`} checked={picked}
                                onChange={() => change((nb) => {
                                  if (nb.fields[fk]) { delete nb.fields[fk]; delete nb.aggregates[fk]; } else nb.fields[fk] = true;
                                })} />
                              <span>{f.name}</span>
                              <span className="wb-builder-type">{f.sqlType ?? 'type unknown'}</span>
                            </label>
                            {picked && (
                              <select className="fb-sel" aria-label={`Aggregate ${fk}`} data-testid={`wb-builder-agg-${fk}`}
                                value={build.aggregates[fk] ?? ''}
                                onChange={(e) => change((nb) => {
                                  if (e.target.value) nb.aggregates[fk] = e.target.value as AggFn; else delete nb.aggregates[fk];
                                })}>
                                <option value="">as is</option>
                                {AGG_FNS.filter((fn) => fn === 'COUNT' || fn === 'MIN' || fn === 'MAX' || isNumericType(f.type))
                                  .map((fn) => <option key={fn} value={fn}>{fn}</option>)}
                              </select>
                            )}
                          </div>
                        );
                      })}
                    </fieldset>
                  ))}
                  <label className="wb-builder-field">
                    <input type="checkbox" data-testid="wb-builder-count" checked={build.countAll}
                      onChange={() => change((nb) => { nb.countAll = !nb.countAll; })} />
                    <span>Count rows — <code>COUNT(*) AS n</code></span>
                  </label>
                  <label className="wb-builder-field">
                    <input type="checkbox" data-testid="wb-builder-distinct" checked={build.distinct}
                      onChange={() => change((nb) => { nb.distinct = !nb.distinct; })} />
                    <span>Distinct rows only</span>
                  </label>
                  {(Object.keys(build.aggregates).length > 0 || build.countAll) && (
                    <p className="wb-builder-note" data-testid="wb-builder-grouping">
                      With an aggregate, every other ticked column groups the rows; an unticked class adds no columns.
                    </p>
                  )}
                </Section>

                <WhereSection filters={build.filters} fields={allFields}
                  onChange={(filters) => change((nb) => { nb.filters = filters; })} />

                <Section title="Having" hint="Filters groups by an aggregate." ref={havingBox}>
                  {aggs.length === 0 && unComparable.length === 0 ? (
                    <p className="wb-builder-blocked" data-testid="wb-builder-having-blocked">
                      HAVING filters groups, not rows — add an aggregate (a COUNT, SUM, … above, or Count rows) first.
                    </p>
                  ) : aggs.length === 0 ? (
                    <p className="wb-builder-blocked" data-testid="wb-builder-having-blocked">
                      HAVING compares an aggregate with a number, and {unComparable.join(', ')} {unComparable.length === 1 ? 'is not one' : 'are not numbers'} —
                      add a COUNT, SUM or AVG, or Count rows, to filter groups.
                    </p>
                  ) : (
                    <>
                      <HavingSection having={build.having} options={aggs} box={havingBox}
                        onAdd={(h) => change((nb) => { nb.having.push(h); })}
                        onRemove={(id) => change((nb) => { nb.having = nb.having.filter((h) => h.id !== id); })} />
                      {unComparable.length > 0 && (
                        <p className="wb-builder-note" data-testid="wb-builder-having-skipped">
                          Not offered: {unComparable.join(', ')} — HAVING compares with a number, and {unComparable.length === 1 ? 'it is not one' : 'they are not numbers'}.
                        </p>
                      )}
                    </>
                  )}
                </Section>

                <Section title="Order by" hint="Only the query's outputs can be sorted on.">
                  {build.orders.length > 0 && (
                    <ul className="wb-builder-hops">
                      {build.orders.map((o) => (
                        <li key={o.id} className="wb-builder-hop">
                          <code>{orderLabel(o)}</code>
                          <button type="button" className="btn btn-ghost sm" aria-label={`Sort ${orderLabel(o)} ${o.dir === 'ASC' ? 'descending' : 'ascending'} instead`}
                            onClick={() => change((nb) => {
                              nb.orders = nb.orders.map((x) => (x.id === o.id ? { ...x, dir: x.dir === 'ASC' ? 'DESC' : 'ASC' } as OrderClause : x));
                            })}>{o.dir === 'ASC' ? '↑ ascending' : '↓ descending'}</button>
                          <button type="button" className="fb-chip-x" aria-label={`Stop sorting by ${orderLabel(o)}`}
                            onClick={() => {
                              change((nb) => { nb.orders = nb.orders.filter((x) => x.id !== o.id); });
                              focusAfter(() => orderSelect.current);
                            }}>×</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="wb-builder-pick">
                    <select ref={orderSelect} data-testid="wb-builder-order" aria-label="Sort by" className="fb-sel wb-builder-wide"
                      value={pickedOrder ? pickedOrder.label : ''} onChange={(e) => setOrderPick(e.target.value)}>
                      <option value="">— pick an output —</option>
                      {sortable.map((o) => <option key={o.label} value={o.label}>{o.label}</option>)}
                    </select>
                    <button type="button" className="btn btn-ghost sm" data-testid="wb-builder-add-order" disabled={!pickedOrder}
                      title={pickedOrder ? undefined : 'Pick an output first'}
                      onClick={() => {
                        const opt = pickedOrder;
                        if (!opt) return;
                        change((nb) => { nb.orders.push({ id: nextId('o'), cls: opt.cls, field: opt.field, alias: opt.alias, dir: opt.alias ? 'DESC' : 'ASC' }); });
                        setOrderPick('');
                        // The button disables under focus: back to the picker for the next sort.
                        focusAfter(() => orderSelect.current);
                      }}>+ add sort</button>
                  </div>
                </Section>
              </>
            )}
          </>
        )}
        <div className="plan-block">
          <div className="plan-head">
            <span className="ochip ochip-int sm">oql</span>
            <span className="plan-sub" id="wb-builder-preview-label">what the builder will write — no LIMIT: the result pages by 1,000 rows</span>
          </div>
          <pre className="plan-pre" data-testid="wb-builder-preview" aria-labelledby="wb-builder-preview-label">{oql || 'Pick a class to start.'}</pre>
        </div>
      </div>
      <div className="wb-builder-foot">
        <button type="button" className="btn btn-primary" data-testid="wb-builder-insert" disabled={!oql}
          onClick={() => props.onInsert(oql)}>Insert as new tab</button>
        {props.target ? (
          <button type="button" className="btn btn-ghost" data-testid="wb-builder-update" disabled={!oql}
            title={`Replace the text of “${props.target.title}” — the builder wrote it and nobody has typed there since`}
            onClick={() => props.onUpdate(oql)}>Update tab {props.target.position}</button>
        ) : props.detached ? (
          <span className="wb-builder-note" data-testid="wb-builder-detached">{props.detached}</span>
        ) : null}
      </div>
    </Dialog>
  );
}

function Section({ title, hint, children, ref }: { title: string; hint: string; children: React.ReactNode; ref?: React.Ref<HTMLElement> }) {
  const id = `wb-builder-sec-${title.toLowerCase().replace(/\s+/g, '-')}`;
  return (
    <section className="wb-builder-sec" aria-labelledby={id} ref={ref}>
      {/* Focusable by script only: where focus lands when the control that had it is gone. */}
      <h3 id={id} className="wb-builder-sec-h" tabIndex={-1}>{title}<span className="wb-builder-sec-hint">{hint}</span></h3>
      {children}
    </section>
  );
}

/** Drop the conditions `gone` names, keeping every other group's boundary (`removeFromGroup`). */
function removeWhere(filters: Predicate[], gone: (f: Predicate) => boolean): Predicate[] {
  return filters.filter(gone).reduce((acc, f) => removeFromGroup(acc, f.id), filters);
}

/**
 * WHERE as OR-groups, captioned by what they mean (J5-F8): AND binds tighter than OR, so a row is
 * kept when every condition of any one group holds. No parentheses — the grammar has none (D6).
 */
function WhereSection(props: {
  filters: Predicate[];
  fields: Array<{ cls: string; name: string; type: string }>;
  onChange: (filters: Predicate[]) => void;
}) {
  const groups = filterGroups(props.filters);
  const [draft, setDraft] = useState<{ group: number; pred: Predicate } | null>(null);
  const box = useRef<HTMLElement>(null);
  const focusAfter = useFocusAfterRender();
  /** The button below the groups: "+ condition", or "+ or group" once a group exists. */
  const addBelow = () => inside(box, '.wb-builder-actions button');

  function start(group: number) {
    const f = props.fields[0];
    if (!f) return;
    setDraft({ group, pred: { id: 'draft', cls: f.cls, field: f.name, type: f.type, op: opsForType(f.type)[0], value: '' } });
    // The button that opened it may go with it: focus moves into the new condition.
    focusAfter(() => inside(box, '.fb-draft select'));
  }

  /** Close the draft — added or cancelled — and give focus back to what opened it. */
  function finish(added: boolean) {
    if (!draft) return;
    const group = draft.group;
    const startedNewGroup = group >= groups.length;
    if (added) props.onChange(insertIntoGroup(props.filters, group, { ...draft.pred, id: nextId('f') }));
    setDraft(null);
    focusAfter(startedNewGroup ? addBelow : () => inside(box, `[data-testid="wb-where-add-${group}"]`) ?? addBelow());
  }

  const problem = draft && !NEEDS_NO_VALUE.has(draft.pred.op) ? literalProblem(draft.pred.type, draft.pred.value) : null;

  return (
    <Section title="Where" hint="Keeps the rows that match." ref={box}>
      {groups.length > 0 && (
        <div data-testid="wb-where-groups" className="wb-builder-groups">
          {groups.map((g, gi) => (
            <div key={g[0].id} className="wb-builder-group" role="group" aria-label={`Condition group ${gi + 1}: every condition in it must hold`}>
              {gi > 0 && <span className="wb-builder-or">or</span>}
              {g.map((f, fi) => (
                <span key={f.id} className="fb-chip">
                  {fi > 0 && <span className="cb-and">and</span>}
                  <span className="fb-chip-f">{f.cls}.{f.field}</span>
                  <span className="fb-chip-op">{f.op}</span>
                  {!NEEDS_NO_VALUE.has(f.op) && <span className="fb-chip-v">{String(f.value ?? '')}</span>}
                  <button type="button" className="fb-chip-x" aria-label={`Remove condition ${f.cls}.${f.field} ${f.op}`}
                    onClick={() => {
                      props.onChange(removeFromGroup(props.filters, f.id));
                      focusAfter(() => inside(box, '.fb-draft select') ?? addBelow());
                    }}>×</button>
                </span>
              ))}
              <button type="button" className="cb-group-add" data-testid={`wb-where-add-${gi}`} onClick={() => start(gi)}
                title="Add a condition every row of this group must also meet">+ and</button>
            </div>
          ))}
          {groups.length > 1 && (
            <p className="wb-builder-note" data-testid="wb-where-caption">
              Rows matching any group are kept; within a group, every condition must hold.
            </p>
          )}
        </div>
      )}
      {draft ? (
        <div className="fb-draft" role="group" aria-label="New condition">
          <span className="cb-tag">{draft.group >= groups.length ? (groups.length === 0 ? 'where' : 'or') : 'and'}</span>
          <select className="fb-sel" aria-label="Column" value={`${draft.pred.cls}.${draft.pred.field}`}
            onChange={(e) => {
              const f = props.fields.find((x) => `${x.cls}.${x.name}` === e.target.value);
              if (f) setDraft({ ...draft, pred: { ...draft.pred, cls: f.cls, field: f.name, type: f.type, op: opsForType(f.type)[0], value: '' } });
            }}>
            {props.fields.map((f) => <option key={`${f.cls}.${f.name}`} value={`${f.cls}.${f.name}`}>{f.cls}.{f.name}</option>)}
          </select>
          <select className="fb-sel fb-sel-op" aria-label="Comparison" value={draft.pred.op}
            onChange={(e) => setDraft({ ...draft, pred: { ...draft.pred, op: e.target.value } })}>
            {opsForType(draft.pred.type).map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          {!NEEDS_NO_VALUE.has(draft.pred.op) && (draft.pred.type === 'boolean' ? (
            <select className="fb-sel" aria-label="Value" value={String(draft.pred.value ?? '')}
              onChange={(e) => setDraft({ ...draft, pred: { ...draft.pred, value: e.target.value } })}>
              <option value="">—</option><option value="true">true</option><option value="false">false</option>
            </select>
          ) : (
            <input className="fb-val" aria-label="Value" data-testid="wb-builder-value" type={inputType(draft.pred.type)}
              inputMode={isNumericType(draft.pred.type) ? 'decimal' : undefined}
              value={String(draft.pred.value ?? '')} aria-invalid={!!problem} aria-describedby={problem ? 'wb-builder-value-problem' : undefined}
              onChange={(e) => setDraft({ ...draft, pred: { ...draft.pred, value: e.target.value } })}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !problem) { e.preventDefault(); finish(true); }
              }} />
          ))}
          <button type="button" className="fb-ok" data-testid="wb-builder-add-condition" disabled={!!problem} aria-label="Add this condition"
            onClick={() => finish(true)}>✓</button>
          <button type="button" className="fb-chip-x" aria-label="Cancel" onClick={() => finish(false)}>×</button>
          {problem && <span className="wb-builder-note" id="wb-builder-value-problem" role="status">{problem}</span>}
        </div>
      ) : (
        <div className="wb-builder-actions">
          <button type="button" className="btn btn-ghost sm" data-testid={groups.length === 0 ? 'wb-builder-where' : 'wb-where-add-group'}
            disabled={props.fields.length === 0} onClick={() => start(groups.length)}
            title={groups.length === 0 ? 'Keep only the rows that meet a condition' : 'Also keep rows that meet a different set of conditions'}>
            {groups.length === 0 ? '+ condition' : '+ or group'}
          </button>
        </div>
      )}
    </Section>
  );
}

/** HAVING over the SELECT list's aggregates only (J5-F2): the planner refuses any other. */
function HavingSection(props: {
  having: HavingClause[];
  options: Array<{ label: string; fn: AggFn; field: string | null }>;
  /** The Having section, where focus is looked for once a draft or a chip is gone. */
  box: RefObject<HTMLElement | null>;
  onAdd: (h: HavingClause) => void;
  onRemove: (id: string) => void;
}) {
  const [draft, setDraft] = useState<{ label: string; op: string; value: string } | null>(null);
  const focusAfter = useFocusAfterRender();
  // The same rule as a WHERE number (formatPredicate's NUMERIC): `.5` and `1e3` pass Number() but
  // OqlParser's lexer reads `.` as DOT and `e3` as a word, so the query written would not parse.
  const problem = draft ? literalProblem('decimal', draft.value) : null;
  const addButton = () => inside(props.box, '[data-testid="wb-builder-having"]');
  function finish(added: boolean) {
    if (!draft) return;
    if (added) {
      const opt = props.options.find((o) => o.label === draft.label);
      if (!opt || problem) return;
      props.onAdd({ id: nextId('h'), fn: opt.fn, field: opt.field, op: draft.op, value: draft.value.trim() });
    }
    setDraft(null);
    focusAfter(addButton);
  }
  return (
    <>
      {props.having.map((h) => (
        <span key={h.id} className="fb-chip">
          <span className="fb-chip-f">{h.field ? `${h.fn}(${h.field})` : `${h.fn}(*)`}</span>
          <span className="fb-chip-op">{h.op}</span>
          <span className="fb-chip-v">{h.value}</span>
          <button type="button" className="fb-chip-x" aria-label="Remove this HAVING condition"
            onClick={() => { props.onRemove(h.id); focusAfter(() => inside(props.box, '.fb-draft select') ?? addButton()); }}>×</button>
        </span>
      ))}
      {draft ? (
        <div className="fb-draft" role="group" aria-label="New HAVING condition">
          <select className="fb-sel" aria-label="Aggregate" value={draft.label} onChange={(e) => setDraft({ ...draft, label: e.target.value })}>
            {props.options.map((o) => <option key={o.label} value={o.label}>{o.label}</option>)}
          </select>
          <select className="fb-sel fb-sel-op" aria-label="Comparison" value={draft.op} onChange={(e) => setDraft({ ...draft, op: e.target.value })}>
            {HAVING_OPS.map((o) => <option key={o} value={o}>{o}</option>)}
          </select>
          <input className="fb-val" type="text" inputMode="decimal" aria-label="Value" data-testid="wb-builder-having-value" value={draft.value}
            aria-invalid={!!problem} aria-describedby={problem ? 'wb-builder-having-problem' : undefined}
            onChange={(e) => setDraft({ ...draft, value: e.target.value })}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } }} />
          <button type="button" className="fb-ok" disabled={!!problem} aria-label="Add this HAVING condition" onClick={() => finish(true)}>✓</button>
          <button type="button" className="fb-chip-x" aria-label="Cancel" onClick={() => finish(false)}>×</button>
          {problem && <span className="wb-builder-note" id="wb-builder-having-problem" role="status">{problem}</span>}
        </div>
      ) : (
        <div className="wb-builder-actions">
          <button type="button" className="btn btn-ghost sm" data-testid="wb-builder-having"
            onClick={() => {
              setDraft({ label: props.options[0].label, op: '>', value: '' });
              focusAfter(() => inside(props.box, '.fb-draft select'));
            }}>+ having</button>
        </div>
      )}
    </>
  );
}
