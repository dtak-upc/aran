import { QueryCatalog, CatalogClass, type CubeEdgeTier } from '../services/types';
import { catalogProperties } from './catalogClass';

/**
 * How the builder writes and checks a literal for a column (UI Tier B3, §4.3 S8): from the type the
 * `int_` view hands the column back as (W-B4's `sqlType`). `unknown` is honest — no type was
 * recorded — and offers only the comparisons every type supports.
 */
export type FieldType = 'string' | 'integer' | 'decimal' | 'boolean' | 'date' | 'datetime' | 'unknown';

export interface WorkbenchField {
  name: string;
  type: FieldType;
  /** The engine's type name, for display; null when none was recorded. */
  sqlType: string | null;
}

/** The builder's type for an engine type name (`ResultColumn.typeName`'s vocabulary). */
export function builderType(sqlType: string | null | undefined): FieldType {
  const t = (sqlType ?? '').toUpperCase();
  if (!t) return 'unknown';
  if (/^(VARCHAR|CHAR|TEXT|STRING)/.test(t)) return 'string';
  if (/^(TINYINT|SMALLINT|INTEGER|INT|BIGINT|HUGEINT|UTINYINT|USMALLINT|UINTEGER|UBIGINT)\b/.test(t)) return 'integer';
  if (/^(DECIMAL|NUMERIC|DOUBLE|FLOAT|REAL)/.test(t)) return 'decimal';
  if (t === 'BOOLEAN') return 'boolean';
  if (t === 'DATE') return 'date';
  if (t.startsWith('TIMESTAMP')) return 'datetime';
  return 'unknown';
}

export interface WorkbenchClass extends CatalogClass {
  fields: WorkbenchField[];
}

export interface Predicate {
  id: string;
  cls: string;
  field: string;
  type: string;
  op: string;
  value: string | number | boolean | null;
  or?: boolean; // true → OR with preceding group; false/undefined → AND
}

export interface OrderClause {
  id: string;
  cls: string;
  field: string;
  dir: 'ASC' | 'DESC';
  /**
   * Order by an aggregate's output alias (`ORDER BY n DESC`) rather than a class property. When
   * set, `cls`/`field` are ignored — an aggregate has no class column to name (J5-F9).
   */
  alias?: string;
}

export const AGG_FNS = ['COUNT', 'SUM', 'AVG', 'MIN', 'MAX'] as const;
export type AggFn = typeof AGG_FNS[number];

export interface HavingClause {
  id: string;
  fn: AggFn;
  field: string | null; // 'ClassName.field' or null for COUNT(*)
  op: string;
  value: string;
}

export interface BuildState {
  /** The class the FROM path starts at; hops in `joins` grow the path from it, in order. */
  from?: string;
  classes: Record<string, boolean>;
  fields: Record<string, boolean>;
  joins: MappedEdge[];
  filters: Predicate[];
  orders: OrderClause[];
  distinct: boolean;
  aggregates: Record<string, AggFn>; // fieldKey → aggregate function
  having: HavingClause[];
  /** `COUNT(*) AS n` in SELECT: rows per group, or the row total (J5-F9). */
  countAll?: boolean;
}

export interface MappedEdge {
  name: string;
  from: string;
  to: string;
  _key?: string;
}

// Map QueryCatalog to unified classes and edges arrays for the UI
export function getCatalogData(catalog: QueryCatalog | null) {
  if (!catalog || catalog.empty) {
    return { classes: [] as WorkbenchClass[], edges: [], classByName: {} as Record<string, WorkbenchClass> };
  }
  const classByName: Record<string, WorkbenchClass> = {};
  const classes: WorkbenchClass[] = catalog.classes.map(c => {
    // Typed from W-B4's `sqlType` — the class-wide type, the same for every source of the class.
    // No key glyph: nothing in the catalog is verified unique (audit §4.3 S7).
    const fields: WorkbenchField[] = catalogProperties(c)
      .map(p => ({ name: p.name, type: builderType(p.sqlType), sqlType: p.sqlType }));
    return { ...c, fields };
  });
  classes.forEach(c => classByName[c.name] = c);

  // Join properties only: an object property is not joinable in OQL, and a path over one would be
  // a path nobody can run. The schema list keeps showing them, from the catalog.
  const edges: MappedEdge[] = catalog.joinProperties.map((jp, i) => {
    const e: MappedEdge = { name: jp.name, from: jp.leftClass, to: jp.rightClass };
    return { ...e, _key: edgeKey(e, i) };
  });

  return { classes, edges, classByName };
}

export function edgeKey(e: MappedEdge, i: number) {
  return `${e.from}.${e.name}.${e.to}#${i}`;
}

const BARE_IDENT = /^[A-Za-z_][A-Za-z0-9_]*$/;

/**
 * A class, property or alias name as OQL spells it: bare when it is an identifier, double-quoted
 * (with `""` for a quote) otherwise. Keywords are contextual in OQL, so a keyword-spelled name
 * needs no quoting; a header like `first-name` does, or the builder writes text that cannot parse.
 */
export function ident(name: string): string {
  return BARE_IDENT.test(name) ? name : `"${name.replace(/"/g, '""')}"`;
}

function ref(cls: string, field: string): string {
  return `${ident(cls)}.${ident(field)}`;
}

/** The alias `COUNT(*)` is selected under. */
export const COUNT_ALL_ALIAS = 'n';

/** One aggregate the SELECT list computes, under the alias it is emitted with. */
export interface AggregateOutput {
  fn: AggFn;
  /** `Class.field`, or null for `COUNT(*)`. */
  field: string | null;
  alias: string;
}

/**
 * The SELECT list's aggregates, in emission order, each with a unique alias.
 *
 * Aliased because an un-aliased aggregate's output is named after its function — two `COUNT`s
 * collide — and because the grammar can order only by a projection's name, so an aggregate
 * without one cannot be sorted on (J5-F9: "venues by paper count, most first" was unbuildable).
 * The one definition `buildOql`, `orderOptions` and `havingOptions` all read, so the alias a sort
 * names is the alias the SELECT list emits.
 */
export function aggregateOutputs(state: BuildState): AggregateOutput[] {
  const taken = new Set<string>();
  for (const k of Object.keys(state.fields || {})) {
    if (!(state.aggregates || {})[k]) taken.add(splitKey(k)[1]);
  }
  const unique = (base: string) => {
    let alias = base;
    for (let i = 2; taken.has(alias); i++) alias = `${base}_${i}`;
    taken.add(alias);
    return alias;
  };
  const out: AggregateOutput[] = [];
  for (const cls of Object.keys(state.classes || {})) {
    for (const fk of Object.keys(state.fields || {}).filter(k => k.startsWith(cls + '.'))) {
      const fn = (state.aggregates || {})[fk];
      if (!fn) continue;
      const base = `${fn.toLowerCase()}_${splitKey(fk)[1]}`.replace(/[^A-Za-z0-9_]/g, '_');
      out.push({ fn, field: fk, alias: unique(base) });
    }
  }
  if (state.countAll) out.push({ fn: 'COUNT', field: null, alias: unique(COUNT_ALL_ALIAS) });
  return out;
}

function aggregates(state: BuildState): boolean {
  return Object.keys(state.aggregates || {}).length > 0 || !!state.countAll;
}

/**
 * The OQL the builder writes for `state`. No LIMIT is written (§4.3 S8): the server pages every
 * result at 1,000 rows, and a LIMIT the builder appended silently capped every export and data
 * product built from its text at 100 rows (inventory #1, J5-F14).
 */
export function buildOql(state: BuildState): string {
  const classes = Object.keys(state.classes || {});
  const fields = state.fields || {};
  const joins = state.joins || [];
  const filters = state.filters || [];
  const orders = state.orders || [];
  const distinct = state.distinct || false;
  const having = state.having || [];
  if (classes.length === 0) return '';

  const selParts: string[] = [];
  const groupByParts: string[] = [];
  const hasAgg = aggregates(state);
  const aliasOf = new Map(aggregateOutputs(state).filter(a => a.field).map(a => [a.field as string, a.alias]));

  classes.forEach(cn => {
    const picked = Object.keys(fields).filter(k => k.startsWith(cn + '.'));
    if (picked.length === 0) {
      // A join or a filter puts a class on the canvas without picking any of its fields. Beside
      // an aggregate its star is neither aggregated nor grouped, which the planner refuses, so
      // the class stays in FROM/WHERE and contributes no columns.
      if (!hasAgg) selParts.push(`${ident(cn)}.*`);
    } else {
      picked.forEach(p => {
        const [pc, pf] = splitKey(p);
        const fn = (state.aggregates || {})[p];
        if (fn) {
          selParts.push(`${fn}(${ref(pc, pf)}) AS ${ident(aliasOf.get(p) as string)}`);
        } else {
          selParts.push(ref(pc, pf));
          if (hasAgg) groupByParts.push(ref(pc, pf));
        }
      });
    }
  });
  if (state.countAll) {
    const countAll = aggregateOutputs(state).find(a => a.field === null);
    selParts.push(`COUNT(*) AS ${ident(countAll ? countAll.alias : COUNT_ALL_ALIAS)}`);
  }

  let fromStr: string;
  if (joins.length === 0) {
    fromStr = classes.map(ident).join(', ');
  } else {
    const path = orderedPath(state.from, joins);
    fromStr = ident(path.anchor);
    path.hops.forEach(j => { fromStr += ` -[${ident(j.name)}]-> ${ident(j.to)}`; });
  }

  const lines = [];
  lines.push(`SELECT${distinct ? ' DISTINCT' : ''} ` + selParts.join(', '));
  lines.push('FROM ' + fromStr);

  if (filters.length) {
    let whereStr = formatPredicate(filters[0]);
    for (let i = 1; i < filters.length; i++) {
      whereStr += (filters[i].or ? '\n  OR ' : '\n  AND ') + formatPredicate(filters[i]);
    }
    lines.push('WHERE ' + whereStr);
  }

  if (hasAgg && groupByParts.length > 0) {
    lines.push('GROUP BY ' + groupByParts.join(', '));
  }

  if (having.length > 0) {
    lines.push('HAVING ' + having.map(fmtHaving).join('\n  AND '));
  }

  if (orders.length) {
    lines.push('ORDER BY ' + orders.map(o => `${o.alias ? ident(o.alias) : ref(o.cls, o.field)} ${o.dir}`).join(', '));
  }

  return lines.join('\n');
}

/** `Class.field` back into its two names — a field name may itself hold a dot. */
function splitKey(fk: string): [string, string] {
  const i = fk.indexOf('.');
  return [fk.slice(0, i), fk.slice(i + 1)];
}

/**
 * The FROM path as written: the anchor, then each hop in the order it was added, when every hop
 * leaves a class already in the path (the builder only offers such hops). A state that does not
 * read that way — an older, unanchored one — falls back to the chain order.
 */
function orderedPath(from: string | undefined, joins: MappedEdge[]): { anchor: string; hops: MappedEdge[] } {
  if (from) {
    const inPath = new Set([from]);
    const ok = joins.every(j => {
      if (!inPath.has(j.from)) return false;
      inPath.add(j.to);
      return true;
    });
    if (ok) return { anchor: from, hops: joins };
  }
  const chain = sortJoinChain(joins);
  return { anchor: chain[0].from, hops: chain };
}

/** One join the builder may add: a join property from a class in the path to one that is not. */
export interface HopOption {
  property: string;
  /** The class already in the path. */
  from: string;
  /** The class the hop adds. */
  to: string;
  /** The property's trust tier (W-B4): HYPOTHESIS joins can multiply rows. */
  tier: CubeEdgeTier | null;
  /** Stable key for the option list and the hop it becomes. */
  key: string;
}

/**
 * The hops the builder may offer next (§4.3 S8, W-B8): every JOIN property with one side in the
 * path and the other side outside it, in either direction — the planner binds a hop's key against
 * whichever side is already in the path — never a self-join and never back into the path (OQL
 * refuses both), and never an object property (the planner indexes join properties only).
 */
export function hopOptions(catalog: QueryCatalog | null, path: string[]): HopOption[] {
  if (!catalog || path.length === 0) return [];
  const inPath = new Set(path);
  const out: HopOption[] = [];
  for (const jp of [...catalog.joinProperties].sort((a, b) => a.name.localeCompare(b.name))) {
    if (jp.leftClass === jp.rightClass) continue;
    const leftIn = inPath.has(jp.leftClass);
    const rightIn = inPath.has(jp.rightClass);
    if (leftIn === rightIn) continue;
    const from = leftIn ? jp.leftClass : jp.rightClass;
    const to = leftIn ? jp.rightClass : jp.leftClass;
    out.push({ property: jp.name, from, to, tier: jp.tier ?? null, key: `${from}.${jp.name}.${to}` });
  }
  return out;
}

/**
 * Why the builder cannot offer a join from the path, in words (§4.3 S8: "blocked states explain
 * themselves"), or null when it can. Object properties are named, since they are what a reader of
 * the schema expects to join through.
 */
export function whyNoHops(catalog: QueryCatalog | null, path: string[]): string | null {
  if (!catalog || path.length === 0 || hopOptions(catalog, path).length > 0) return null;
  const inPath = new Set(path);
  const objectProps = catalog.objectProperties.filter(op => inPath.has(op.domainClass) || inPath.has(op.rangeClass));
  const selfJoins = catalog.joinProperties.filter(jp => jp.leftClass === jp.rightClass && inPath.has(jp.leftClass));
  const parts = [`No join property leads from ${path.length === 1 ? path[0] : 'these classes'} to another class — OQL joins through a path of join properties.`];
  if (objectProps.length > 0) parts.push(`${objectProps.map(o => o.name).join(', ')} ${objectProps.length === 1 ? 'is an object property' : 'are object properties'}, which OQL cannot join through.`);
  if (selfJoins.length > 0) parts.push(`${selfJoins.map(j => j.name).join(', ')} joins a class to itself, which OQL refuses.`);
  return parts.join(' ');
}

/** One column the query outputs, which is all ORDER BY can name (the planner refuses the rest). */
export interface OrderOption {
  label: string;
  cls: string;
  field: string;
  alias?: string;
}

/**
 * What ORDER BY may offer: the query's outputs and nothing else (J5-F9). The planner refuses an
 * ORDER BY key that is not projected ("not found in SELECT output"), and the picker used to list
 * every field of every class in the query while never listing an aggregate.
 *
 * Grouped: the group keys, then the aggregate aliases. Ungrouped: each picked field, and every
 * field of a class selected whole (`Class.*`).
 */
export function orderOptions(
  state: BuildState,
  catalogData: { classByName: Record<string, WorkbenchClass> },
): OrderOption[] {
  const out: OrderOption[] = [];
  const hasAgg = aggregates(state);
  for (const cls of Object.keys(state.classes || {})) {
    const picked = Object.keys(state.fields || {}).filter(k => k.startsWith(cls + '.'));
    if (picked.length === 0) {
      if (hasAgg) continue;
      for (const f of catalogData.classByName[cls]?.fields ?? []) {
        out.push({ label: `${cls}.${f.name}`, cls, field: f.name });
      }
      continue;
    }
    for (const fk of picked) {
      if ((state.aggregates || {})[fk]) continue;
      out.push({ label: fk, cls, field: splitKey(fk)[1] });
    }
  }
  for (const a of aggregateOutputs(state)) out.push({ label: a.alias, cls: '', field: '', alias: a.alias });
  return out;
}

/** One aggregate a HAVING predicate may filter on. */
export interface HavingOption {
  label: string;
  fn: AggFn;
  field: string | null;
}

/**
 * What HAVING may filter on: exactly the SELECT list's aggregates (J5-F2). Without one there are
 * no groups — the planner used to drop such a HAVING and return every row under a chip that read
 * "having COUNT(*) > 5", and now refuses it. `COUNT(*)` is offered only when it is selected: the
 * planner refuses a HAVING aggregate the SELECT list does not compute.
 *
 * HAVING compares with a number literal, so given the catalog only an aggregate that IS a number is
 * offered: COUNT, SUM and AVG always, MIN/MAX only over a numeric column. `MIN(Paper.title) > 5`
 * is VARCHAR against an integer, which DuckDB refuses when the query runs — a builder that writes
 * it breaks S8's promise of writing only what runs.
 */
export function havingOptions(
  state: BuildState,
  catalogData?: { classByName: Record<string, WorkbenchClass> },
): HavingOption[] {
  return aggregateOutputs(state)
    .filter(a => !catalogData || aggregateIsNumeric(a, catalogData))
    .map(a => ({
      label: aggregateLabel(a),
      fn: a.fn,
      field: a.field,
    }));
}

function aggregateLabel(a: { fn: AggFn; field: string | null }): string {
  return a.field ? `${a.fn}(${a.field})` : `${a.fn}(*)`;
}

function aggregateIsNumeric(
  a: { fn: AggFn; field: string | null },
  catalogData: { classByName: Record<string, WorkbenchClass> },
): boolean {
  if (a.fn !== 'MIN' && a.fn !== 'MAX') return true;
  if (!a.field) return false;
  const [cls, name] = splitKey(a.field);
  return isNumericType(catalogData.classByName[cls]?.fields.find(f => f.name === name)?.type);
}

/** Whether a property of this type holds a number: what SUM/AVG take and what a numeric keyboard fits. */
export function isNumericType(type: string | undefined): boolean {
  return type === 'integer' || type === 'decimal';
}

/** The SELECT list's aggregates HAVING cannot compare with a number (MIN/MAX of a non-number), as labels. */
export function nonNumericAggregates(
  state: BuildState,
  catalogData: { classByName: Record<string, WorkbenchClass> },
): string[] {
  return aggregateOutputs(state).filter(a => !aggregateIsNumeric(a, catalogData)).map(aggregateLabel);
}

/**
 * Drop the ORDER BY and HAVING clauses the current selection no longer supports — an order on a
 * column that stopped being an output, a HAVING on an aggregate that was removed. Applied after
 * every builder change, so a clause leaves with its cause instead of turning into a query the
 * planner refuses.
 */
export function pruneBuild<T extends BuildState>(
  state: T,
  catalogData: { classByName: Record<string, WorkbenchClass> },
): T {
  const outputs = orderOptions(state, catalogData);
  const validOrder = (o: OrderClause) => outputs.some(opt =>
    o.alias ? opt.alias === o.alias : (!opt.alias && opt.cls === o.cls && opt.field === o.field));
  const aggs = havingOptions(state, catalogData);
  const validHaving = (h: HavingClause) => aggs.some(a => a.fn === h.fn && a.field === h.field);
  return {
    ...state,
    orders: (state.orders || []).filter(validOrder),
    having: (state.having || []).filter(validHaving),
  };
}

/**
 * The WHERE filters as the parser reads them: AND binds tighter than OR, so each OR starts a new
 * group and a row matches when every condition of any one group holds (J5-F8). The chips used to
 * read left to right with no grouping on screen, so "venue = VLDB AND year = 2023 OR year = 2024"
 * looked like a venue filter while it returned every 2024 paper of every venue.
 */
export function filterGroups(filters: Predicate[]): Predicate[][] {
  const groups: Predicate[][] = [];
  filters.forEach((f, i) => {
    if (i === 0 || f.or) groups.push([f]);
    else groups[groups.length - 1].push(f);
  });
  return groups;
}

/** Insert a condition at the end of OR-group `groupIdx`; an index past the last group starts a new one. */
export function insertIntoGroup(filters: Predicate[], groupIdx: number, pred: Predicate): Predicate[] {
  const groups = filterGroups(filters);
  if (groupIdx >= groups.length) {
    return [...filters, { ...pred, or: filters.length > 0 }];
  }
  groups[groupIdx] = [...groups[groupIdx], { ...pred, or: false }];
  return groups.flatMap((g, gi) => g.map((p, pi) => ({ ...p, or: gi > 0 && pi === 0 })));
}

/**
 * Remove one condition, keeping every group's boundary where it was. A group starts at the
 * predicate whose `or` flag is set, so removing that head by id alone would fold the rest of its
 * group into the previous one — an OR the user never touched silently becoming an AND (J5-F8).
 */
export function removeFromGroup(filters: Predicate[], id: string): Predicate[] {
  return filterGroups(filters)
    .map(g => g.filter(p => p.id !== id))
    .filter(g => g.length > 0)
    .flatMap((g, gi) => g.map((p, pi) => ({ ...p, or: gi > 0 && pi === 0 })));
}

function sortJoinChain(joins: MappedEdge[]): MappedEdge[] {
  if (joins.length <= 1) return joins;
  const toSet = new Set(joins.map(j => j.to));
  const roots = joins.filter(j => !toSet.has(j.from));
  if (roots.length === 0) return joins; // cyclic — return as-is
  const sorted: MappedEdge[] = [];
  const visited = new Set<string>();
  let cur: MappedEdge | undefined = roots[0];
  while (cur) {
    if (visited.has(cur._key ?? cur.name)) break;
    visited.add(cur._key ?? cur.name);
    sorted.push(cur);
    const prev: MappedEdge = cur;
    cur = joins.find(j => j.from === prev.to && !(visited.has(j._key ?? j.name)));
  }
  return sorted.length === joins.length ? sorted : joins;
}

export function fmtHaving(h: HavingClause): string {
  const expr = h.field ? `${h.fn}(${ref(...splitKey(h.field))})` : `${h.fn}(*)`;
  return `${expr} ${h.op} ${h.value}`;
}

const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * One WHERE condition as OQL text. A string literal doubles its quotes (`''`) instead of ending
 * early at the first one; a number is written bare only when it is one; a boolean is a keyword.
 * Anything else is quoted as written and left for the server to refuse by name ("literal '12abc'
 * is not a valid BIGINT value") — the builder used to write `0` for an empty or garbled number,
 * a filter nobody asked for.
 */
export function formatPredicate(f: Predicate): string {
  const lhs = ref(f.cls, f.field);
  if (f.op === 'IS NULL' || f.op === 'IS NOT NULL') return `${lhs} ${f.op}`;
  let v = f.value == null ? '' : String(f.value).trim();
  // A browser's date-time picker writes `2024-03-01T09:30`; the engine reads `2024-03-01 09:30:00`.
  const dt = f.type === 'datetime' ? DATETIME.exec(v) : null;
  if (dt) v = `${dt[1]} ${dt[2]}${dt[3] ?? ':00'}`;
  const quoted = `'${v.replace(/'/g, "''")}'`;
  let literal = quoted;
  if (isNumericType(f.type) && NUMERIC.test(v)) literal = v;
  else if (f.type === 'boolean' && /^(true|false)$/i.test(v)) literal = v.toUpperCase();
  return `${lhs} ${f.op} ${literal}`;
}

// Only operators OqlParser accepts. LIKE, IN and BETWEEN used to be offered here and were
// refused by the backend on Run — D6 keeps them out of the grammar until v1.1, so the builder
// must not offer them either. A text or unknown-typed column gets equality and the null tests
// only: ordering text by a quoted value is rarely what a builder user means, and an unknown type
// may refuse a range against a number (`typed-columns-and-costing.md`).
export const OPS_BY_TYPE: Record<FieldType, string[]> = {
  string:   ['=', '!=', 'IS NULL', 'IS NOT NULL'],
  unknown:  ['=', '!=', 'IS NULL', 'IS NOT NULL'],
  date:     ['=', '!=', '>', '<', '>=', '<=', 'IS NULL', 'IS NOT NULL'],
  datetime: ['=', '!=', '>', '<', '>=', '<=', 'IS NULL', 'IS NOT NULL'],
  integer:  ['=', '!=', '>', '<', '>=', '<=', 'IS NULL', 'IS NOT NULL'],
  decimal:  ['=', '!=', '>', '<', '>=', '<=', 'IS NULL', 'IS NOT NULL'],
  boolean:  ['=', '!=', 'IS NULL', 'IS NOT NULL'],
};

export function opsForType(type: string): string[] {
  return OPS_BY_TYPE[type as FieldType] || OPS_BY_TYPE.unknown;
}

const INTEGER = /^-?\d+$/;
/**
 * A number Number() reads but OqlParser does not: its lexer reads `.5` as DOT then 5 and `1e3` as
 * 1 then the word `e3`, and has no unary plus — and a number input accepts all three.
 */
const PLAIN_DIGITS = 'Write it in plain digits, like 0.5 or 1000 — OQL reads no leading point, exponent or plus sign.';
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const DATETIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(:\d{2})?$/;

/**
 * Why `value` is not a literal of `type`, in words for the person typing it — or null when it is.
 * The builder holds such a condition back instead of writing text the server would refuse with
 * "literal '…' is not a valid BIGINT value"; the editor stays free to send anything (R1).
 */
export function literalProblem(type: string, value: string | number | boolean | null): string | null {
  const v = value == null ? '' : String(value).trim();
  if (v === '') return 'Give a value.';
  switch (type) {
    case 'integer': return INTEGER.test(v) ? null : 'A whole number, like 2024.';
    case 'decimal': return NUMERIC.test(v) ? null : Number.isFinite(Number(v)) ? PLAIN_DIGITS : 'A number, like 9.5.';
    case 'boolean': return /^(true|false)$/i.test(v) ? null : 'true or false.';
    case 'date': return DATE.test(v) ? null : 'A date as yyyy-MM-dd, like 2024-03-01.';
    case 'datetime': return DATETIME.test(v) ? null : 'A date and time as yyyy-MM-dd HH:mm:ss.';
    default: return null;
  }
}
