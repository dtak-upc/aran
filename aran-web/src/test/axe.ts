import axe, { type RunOptions } from 'axe-core'

/**
 * Every axe rule but two. Contrast needs layout jsdom does not have — the skins' token pairs are
 * held by `lib/tokenContrast.test.ts`, `components/ui/contrast.test.tsx` and
 * `components/frontdoor/contrast.test.ts` instead — and `region` is about the app shell a view
 * renders inside, not the view.
 */
const JSDOM_RULES: RunOptions = { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } }

/**
 * axe-core over `root` (the whole document unless a test scopes it to its render's container),
 * each violation as `<rule>: <the nodes' selectors>` — so a passing render is `[]` and a failing
 * one names what to fix.
 */
export async function axeViolations(root: Element = document.body): Promise<string[]> {
  const res = await axe.run(root, JSDOM_RULES)
  return res.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)
}
