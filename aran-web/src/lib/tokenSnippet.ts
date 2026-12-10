import type { QueryCatalog } from '@/services/types'
import { oqlName } from './oqlFindings'
import { pythonSnippet } from './oqlText'

/**
 * The "Use it from Python" example on a freshly minted token (J6-F18 / J7-F21). It used to query
 * the demo class `Paper`, so a user's first call with a new token failed on a class their tenant
 * does not have. The example now names the chosen project's first class and one of its columns,
 * and says so plainly when nothing is promoted yet instead of inventing one.
 */
export function exampleOqlFrom(catalog: QueryCatalog | null): string | null {
  if (!catalog || catalog.empty) return null
  for (const cls of catalog.classes) {
    const column = cls.sources.flatMap((s) => s.columns).find((c) => c.globalName)
    // Quoted where the language cannot write the name bare, so the example runs as it is copied.
    if (column) return `SELECT ${oqlName(cls.name)}.${oqlName(column.globalName)} FROM ${oqlName(cls.name)}`
  }
  return null
}

const shellString = (s: string) => `"${s.replace(/(["\\$`])/g, '\\$1')}"`

/**
 * The example under a new token: the Python client, as the workbench's "Copy as Python" writes it,
 * with the project named by its handle — what the client, JDBC and agents call a project. The raw
 * export request this replaced took the project's id, which no screen outside the browser shows, and
 * with no project chosen it said nothing was promoted, which was not the reason. The token goes in
 * the environment the client reads, never in the code.
 */
export function pythonTokenSnippet(
  origin: string,
  secret: string,
  oql: string | null,
  project: { id: string; handle?: string } | null,
): string {
  const header = [
    '# In the shell you start Python from (the client installs from a source checkout of Aran:',
    '# pip install -e "./aran-client[pandas]"):',
    `#   export ARAN_URL=${shellString(origin)}`,
    `#   export ARAN_TOKEN=${shellString(secret)}`,
  ]
  const why = project === null
    ? ['# Choose a project above to fill in its handle and a class.']
    : oql === null ? ['# Nothing is promoted in this project yet: promote a schema, then name one of its classes.'] : []
  return [...header, ...why, pythonSnippet(oql ?? 'SELECT <Class>.<property> FROM <Class>', project)].join('\n').trimEnd()
}
