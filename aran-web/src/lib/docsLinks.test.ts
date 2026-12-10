import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { CONFIGURATION_SECTIONS, DOCS_BASE_URL, DOCS_PAGES, docsUrl } from './docsLinks'

describe('docsUrl', () => {
  it("points at a page under the site's /docs route", () => {
    expect(docsUrl('tools/jdbc', 'https://docs.example'))
      .toBe('https://docs.example/docs/tools/jdbc')
  })

  it('defaults to an absolute https base with no trailing slash', () => {
    expect(DOCS_BASE_URL).toMatch(/^https:\/\/[^/]+(\/.*[^/])?$/)
  })

  it('adds a section anchor when given one', () => {
    expect(docsUrl('reference/configuration-reference', 'https://docs.example', 'shape-as-cube'))
      .toBe('https://docs.example/docs/reference/configuration-reference#shape-as-cube')
  })

  // A renamed heading leaves its old anchor landing at the top of the page, silently.
  it.each(Object.values(CONFIGURATION_SECTIONS))('#%s is a heading of the configuration reference', (anchor) => {
    const page = readFileSync(join(process.cwd(), '..', 'docs-site', 'docs', 'reference', 'configuration-reference.md'), 'utf8')
    const anchors = page.split('\n').filter((l) => /^#{2,3} /.test(l))
      .map((l) => l.replace(/^#+ /, '').trim().toLowerCase().replace(/[^a-z0-9 -]/g, '').replace(/ /g, '-'))
    expect(anchors).toContain(anchor)
  })

  // A moved or renamed docs page must fail here, not as a 404 a user clicks into.
  it.each(DOCS_PAGES)('%s exists in docs-site/docs', (page) => {
    expect(existsSync(join(process.cwd(), '..', 'docs-site', 'docs', `${page}.md`))).toBe(true)
  })
})
