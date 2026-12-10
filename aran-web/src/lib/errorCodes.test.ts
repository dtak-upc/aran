import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

// The server's register of error codes. A code the client branches on that the register does not
// list is a branch nothing can take: renamed on the server, or never sent.
const REGISTER = join(process.cwd(), '..', 'aran-core', 'src', 'main', 'resources', 'aran', 'error-codes.json')
const registered = new Set<string>(
  (JSON.parse(readFileSync(REGISTER, 'utf8')) as { codes: { code: string }[] }).codes.map((c) => c.code),
)

// Codes the client makes up itself, for a failure the server never answered.
const CLIENT_OWN: Record<string, string> = {
  JOB_LOST: "the job's event stream ended without a final state",
}

const SOURCE = join(process.cwd(), 'src')

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return sources(path)
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) ? [path] : []
  })
}

/**
 * Every code a source file compares a server answer against: `errorCode === 'X'` (also through
 * `errorCodeOf(e)` and a local `code`), a constant compared that way, and `errorCode: 'X'` where
 * the client builds a failure of its own. A comparison written another way (a `switch`, a `Set`)
 * escapes this scan.
 */
function comparedCodes(text: string): string[] {
  const constants = new Map([...text.matchAll(/\bconst ([A-Z][A-Z0-9_]*) = '([A-Z][A-Z0-9_]*)'/g)].map((m) => [m[1], m[2]]))
  const found = [
    ...[...text.matchAll(/\b(?:errorCode\w*(?:\([^)]*\))?|code)\s*[!=]==\s*'([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1]),
    ...[...text.matchAll(/\berrorCode:\s*'([A-Z][A-Z0-9_]*)'/g)].map((m) => m[1]),
    ...[...text.matchAll(/\berrorCode\s*[!=]==\s*([A-Z][A-Z0-9_]*)\b/g)].map((m) => constants.get(m[1]) ?? `unresolved ${m[1]}`),
  ]
  return found
}

const compared = sources(SOURCE).flatMap((path) =>
  comparedCodes(readFileSync(path, 'utf8')).map((code) => ({ code, file: relative(SOURCE, path) })))

describe('error codes the web client branches on', () => {
  it('finds the comparisons it is meant to police', () => {
    expect(compared.map((c) => c.code)).toEqual(expect.arrayContaining(
      ['INVALID_OQL', 'LICENSE_EXPIRED', 'PROJECT_ROLE_REQUIRED', 'COMPILE_ALREADY_RUNNING', 'VERSION_CONFLICT']))
  })

  it('are all in the server register, or made up by the client on purpose', () => {
    const unknown = compared.filter((c) => !registered.has(c.code) && !(c.code in CLIENT_OWN))
    expect(unknown).toEqual([])
  })

  it('names client codes the server never sends', () => {
    expect(Object.keys(CLIENT_OWN).filter((code) => registered.has(code))).toEqual([])
  })
})
