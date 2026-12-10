import type { CatalogClass } from '../services/types';

/** One property of an integrated class, as the workbench lists it. */
export interface CatalogProperty {
  /** The global property's local name — what OQL writes. */
  name: string;
  /** The global property IRI (the column's name in the int_ view), from the first column carrying it. */
  global: string;
  /** The first type a source states for it; null when none does. */
  sqlType: string | null;
  /** The source property IRI of each column that unfolds to it, in catalog order. */
  sources: string[];
}

/**
 * A class's properties from its sources' columns: one per global name, in first-seen order. The
 * schema list, the OQL completion, the builder's fields and the start examples all read this, so a
 * property cannot be listed in one and typed differently in another.
 */
export function catalogProperties(cls: CatalogClass): CatalogProperty[] {
  const byName = new Map<string, CatalogProperty>();
  for (const s of cls.sources) {
    for (const c of s.columns) {
      const p = byName.get(c.globalName);
      if (!p) {
        byName.set(c.globalName, { name: c.globalName, global: c.global, sqlType: c.sqlType || null, sources: [c.source] });
      } else {
        p.sources.push(c.source);
        if (!p.sqlType && c.sqlType) p.sqlType = c.sqlType;
      }
    }
  }
  return [...byName.values()];
}
