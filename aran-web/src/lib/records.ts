/**
 * `map` without `key`, as a new object — or `map` itself when it holds no such key, so a state
 * update that removes nothing is no change and React skips the render.
 */
export function without<V>(map: Record<string, V>, key: string): Record<string, V> {
  if (!(key in map)) return map;
  const next = { ...map };
  delete next[key];
  return next;
}
