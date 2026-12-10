import type { CatalogClass, QueryCatalog } from '../services/types';
import { catalogProperties } from './catalogClass';
import { oqlName } from './oqlFindings';
import type { QueryLang } from './workbenchRun';

/**
 * The blank tab's "Start from" examples (audit §4.3 S2), generated from the live catalog so every
 * one names classes and properties that exist: the largest class; one hop over the first join
 * property; the most common values of a property, counted, most first. In the SQL tier, the first
 * source table. Offered, never written into the editor until picked.
 *
 * Every statement here is also in the cross-language corpus (`lib/oqlCorpus.ts`), which the
 * query engine's parser reads (`FrontendOqlCorpusTest`, D6: one grammar, the server's).
 */

export interface StartExample {
  title: string;
  text: string;
  lang: QueryLang;
}

function properties(cls: CatalogClass): string[] {
  return catalogProperties(cls).map((p) => p.name);
}

/**
 * The property a starter shows for a class: a text column that is not a join key, so a newcomer's
 * first join reads as names and titles rather than two columns of ids; else any non-key column;
 * else the first.
 */
function readableProperty(cls: CatalogClass, catalog: QueryCatalog): string | undefined {
  const keys = new Set(catalog.joinProperties.flatMap((j) => [
    ...(j.leftClass === cls.name ? [j.leftCol] : []),
    ...(j.rightClass === cls.name ? [j.rightCol] : []),
  ]));
  const props = catalogProperties(cls);
  const nonKey = props.filter((p) => !keys.has(p.global));
  return (nonKey.find((p) => p.sqlType === 'VARCHAR') ?? nonKey[0] ?? props[0])?.name;
}

function ref(cls: string, prop: string): string {
  return `${oqlName(cls)}.${prop === '*' ? '*' : oqlName(prop)}`;
}

export function startExamples(catalog: QueryCatalog | null, lang: QueryLang): StartExample[] {
  if (!catalog || catalog.empty || catalog.classes.length === 0) return [];
  if (lang === 'sql') {
    const table = catalog.classes.flatMap((c) => c.sources).map((s) => s.sourceTable).find((t): t is string => !!t);
    const target = table ?? catalog.classes[0].intView;
    return [{ title: `Rows of ${target}`, text: `SELECT * FROM ${target} LIMIT 100`, lang: 'sql' }];
  }

  const out: StartExample[] = [];
  const largest = [...catalog.classes].sort((a, b) => (b.rowCount ?? 0) - (a.rowCount ?? 0))[0];
  const L = oqlName(largest.name);
  out.push({ title: `Rows of ${largest.name}`, text: `SELECT ${L}.* FROM ${L}`, lang: 'oql' });

  const byName = new Map(catalog.classes.map((c) => [c.name, c]));
  const hop = catalog.joinProperties.find((j) => j.leftClass !== j.rightClass && byName.has(j.leftClass) && byName.has(j.rightClass));
  if (hop) {
    const left = byName.get(hop.leftClass)!;
    const right = byName.get(hop.rightClass)!;
    const lp = readableProperty(left, catalog) ?? '*';
    const rp = readableProperty(right, catalog) ?? '*';
    out.push({
      title: `${left.name} with ${right.name}, over ${hop.name}`,
      text: `SELECT ${ref(left.name, lp)}, ${ref(right.name, rp)}\nFROM ${oqlName(left.name)} -[${oqlName(hop.name)}]-> ${oqlName(right.name)}`,
      lang: 'oql',
    });
  }

  const counted = properties(largest)[0];
  if (counted) {
    const p = ref(largest.name, counted);
    out.push({
      title: `Most common ${counted} in ${largest.name}`,
      text: `SELECT ${p}, COUNT(*) AS n\nFROM ${L}\nGROUP BY ${p}\nORDER BY n DESC\nLIMIT 10`,
      lang: 'oql',
    });
  }
  return out.slice(0, 4);
}
