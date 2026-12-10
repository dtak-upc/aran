// Link-check the built site. Every milestone gate runs this after `docusaurus build`.
//
// Why a script rather than a bare `linkinator` invocation, twice over:
//
//  1. The obvious skip pattern for "external links only"
//     (`^https?://(?!localhost)`) silently matches linkinator's own local server,
//     and the run then reports success after scanning zero links. A gate that
//     passes when it checked nothing is worse than no gate, so this asserts a
//     non-trivial link count as well as a clean result.
//  2. "localhost" is not a synonym for "this site". The documentation legitimately
//     names service URLs — the UI on :5173, the API on :8081, Keycloak on :8080 —
//     and remark autolinks them. Those are examples for a reader to type, not
//     links this build can resolve. Pinning the crawler to a known port and
//     following only that origin is the only rule that distinguishes them.
//
//   node scripts/check-links.mjs [build-dir]      (default: build)
//
// A build made for a base path (DOCS_BASE_URL=/aran/, the published site) links
// to /aran/..., which a server rooted at the build directory cannot answer. Set
// the same variable here and the build is served under that prefix, the way
// GitHub Pages serves it, so the published build is checked as it is published.
import {mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {dirname, join, resolve} from 'node:path';
import {LinkChecker} from 'linkinator';

const MIN_EXPECTED_LINKS = 50;

// Fixed so the skip pattern below can name it. Chosen to avoid every port the
// docs mention and every port the dev stack uses.
const PORT = 8730;
const origin = `^https?://(localhost|127\\.0\\.0\\.1):${PORT}/`;

const buildDir = resolve(process.argv[2] ?? 'build');
// '/aran/' -> 'aran'; '/' -> ''.
const base = (process.env.DOCS_BASE_URL ?? '/').replace(/^\/+|\/+$/g, '');

// With a base path, serve a scratch directory that holds the build under that
// name, plus a one-link page to start from. The crawler follows only pages
// under the address it starts at, and it must start at the server's root: a
// start at /aran is redirected to /aran/ on another host name, and nothing
// below it is then followed.
let root = buildDir;
let scratch;
if (base) {
  scratch = mkdtempSync(join(tmpdir(), 'check-links-'));
  mkdirSync(dirname(join(scratch, base)), {recursive: true});
  symlinkSync(buildDir, join(scratch, base), 'dir');
  writeFileSync(join(scratch, 'index.html'), `<a href="${base}/">the site</a>`);
  root = scratch;
}

const checker = new LinkChecker();

const result = await checker.check({
  path: root,
  recurse: true,
  // Stylesheets carry links too (the fonts' url()s), and they are where a wrong
  // base path shows first.
  checkCss: true,
  port: PORT,
  // Follow this site and nothing else. External links are the network's problem,
  // not the build's, and checking them makes the gate flaky.
  linksToSkip: [`^(?!${origin})`],
});

if (scratch) rmSync(scratch, {recursive: true, force: true});

const broken = result.links.filter((link) => link.state === 'BROKEN');
const checked = result.links.filter((link) => link.state !== 'SKIPPED');

for (const link of broken) {
  console.error(`BROKEN [${link.status ?? '---'}] ${link.url}\n         found on ${link.parent}`);
}

if (broken.length > 0) {
  console.error(`\n${broken.length} broken link(s).`);
  process.exit(1);
}

if (checked.length < MIN_EXPECTED_LINKS) {
  console.error(
    `Only ${checked.length} link(s) were actually checked, which is below the ` +
      `${MIN_EXPECTED_LINKS} expected for this site. The crawl is misconfigured — ` +
      `treating this as a failure rather than a pass.`,
  );
  process.exit(1);
}

console.log(`OK — ${checked.length} links checked${base ? ` under /${base}/` : ''}, none broken.`);
