import { expect } from 'vitest'
import { ANATOMY, followsAnatomy, type AnatomySection } from '@/lib/objectAnatomy'

/**
 * The section ids a rendered object page's tab strip shows, in order — read off each tab's DOM id
 * (`<idPrefix>-tab-<section>`, components/ui/Tabs), so what is checked is the page as rendered,
 * not a list kept beside it.
 */
export function sectionIdsOf(tablist: HTMLElement): string[] {
  return Array.from(tablist.querySelectorAll<HTMLElement>('[role="tab"]')).map((t) => t.id.replace(/^[^-]+-tab-/, ''))
}

/** Every object page holds its standard sections in the anatomy's order (UI Tier C1, review). */
export function expectAnatomy(tablist: HTMLElement, aliases: Record<string, AnatomySection> = {}): void {
  const ids = sectionIdsOf(tablist)
  expect(ids.length, 'the strip has tabs').toBeGreaterThan(0)
  expect(followsAnatomy(ids, aliases), `sections ${ids.join(', ')} keep the order ${ANATOMY.join(' → ')}`).toBe(true)
}
