// Check the external links of the built site over the network.
//
//   node scripts/check-external-links.mjs [build-dir]      (default: build)
//
// check-links.mjs follows this site only. This script takes the other half: it
// gathers every distinct external http(s) URL the built pages link to, and asks
// each one's server whether it is still there. Each URL ends in one of four
// states:
//
//   DEAD     the server answered 404 or 410, or the host name does not resolve
//            (asked twice). These fail the run, each printed with the pages it
//            is on.
//   MOVED    the server redirects to another address, not merely to https or
//            to the same path with or without a trailing slash. Printed with
//            the target and never a failure, because a move is often harmless,
//            but it is not counted as OK: a page that now redirects to a sign-in
//            page or a site's home page has gone. For example
//            https://github.com/settings/tokens redirects to github.com/login.
//   UNKNOWN  a timeout, a refused connection or proxy, 401, 403, 429 or a 5xx.
//            Printed as "could not check" and never a failure: a site that turns
//            away robots has not removed its page.
//   OK       anything else. A soft 404, an error page served with 200, reads as
//            OK; only reading the page could tell it apart.
//
// The links are gathered by the same crawler and the same rule as
// check-links.mjs: a local server on a fixed port, following only that origin.
// Every link the crawler skips because it leaves the site is an external link,
// and the crawler records the page it was found on. Reading the HTML with a
// regular expression instead misses most of them, because the minified pages
// leave attribute values unquoted.
//
// A gate that passes when it checked nothing is worse than no gate, so the run
// also fails when it finds fewer external URLs than this site is known to have,
// counting links to this repository's files (checked in this checkout, below)
// and URLs that go to the network separately, and when not one of the network
// URLs got an answer from its server. A machine that reaches the network only
// through a proxy therefore cannot pass this check (fetch does not read
// HTTPS_PROXY); a machine with direct access, such as a CI runner, can.
//
// Not gathered: the links on the rendered REST reference (/api/rest-endpoints/),
// which the crawler loads but does not follow. Today that is one link, to the
// renderer's own site.
import {lookup} from 'node:dns/promises';
import {existsSync} from 'node:fs';
import {resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {LinkChecker} from 'linkinator';

// Every page's edit link is a repository file, so that count tracks the number
// of pages; the network count is today's handful of real external links.
const MIN_REPO_FILE_URLS = 50;
const MIN_NETWORK_URLS = 4;
const CONCURRENCY = 6;
const TIMEOUT_MS = 15_000;
const RETRY_DELAY_MS = 2_000;
// A plain client name. No contact address: this runs on contributors' machines.
const USER_AGENT = 'aran-docs-link-check/1.0';

// Not the port check-links.mjs uses, so the two can run side by side.
const PORT = 8731;
const ORIGIN = new RegExp(`^https?://(localhost|127\\.0\\.0\\.1):${PORT}/`);

// The site's own published address. The root build links to it (canonical URLs,
// the sitemap) without the published base path, so those links do not resolve
// until the site is published; check-links.mjs checks the pages themselves.
const SITE_HOST = new URL(process.env.DOCS_SITE_URL ?? 'https://dtak-upc.github.io').hostname;

// Addresses the pages give the reader to type, not links to follow: a service
// on the reader's own machine, the names reserved for examples (RFC 2606 and
// RFC 6761), and placeholders such as your-host or <host>.
function isExampleAddress(url) {
  const host = url.hostname.toLowerCase();
  if (['localhost', '127.0.0.1', '0.0.0.0', '[::1]'].includes(host)) return true;
  if (/(^|\.)example\.(com|org|net)$/.test(host)) return true;
  if (/\.(example|test|invalid|localhost)$/.test(host)) return true;
  if (/(^|[.-])your-|^your|%3c|%7b/.test(host)) return true;
  return false;
}

// A link to a file of this repository on its main branch, such as every page's
// edit link, is checked against this checkout instead of the network. The
// public repository receives the tree only when it is published, so a file that
// is new here answers 404 there until then; asking GitHub would fail every new
// page, and skipping these links would miss a link to a file that was moved.
const REPO_FILE = /^https:\/\/github\.com\/dtak-upc\/aran\/(?:blob|tree)\/main\/([^?#]*)/;
const repoRoot = fileURLToPath(new URL('../..', import.meta.url));

function skipReason(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return 'not a valid URL';
  }
  if (isExampleAddress(url)) return 'example address';
  if (url.hostname === SITE_HOST) return "the site's own address";
  return null;
}

// --- Gather -----------------------------------------------------------------

const buildDir = resolve(process.argv[2] ?? 'build');
const found = new Map(); // url -> Set of pages

const crawl = await new LinkChecker().check({
  path: buildDir,
  recurse: true,
  port: PORT,
  linksToSkip: [`^(?!${ORIGIN.source})`],
});

for (const link of crawl.links) {
  if (link.state !== 'SKIPPED' || !/^https?:\/\//i.test(link.url) || ORIGIN.test(link.url)) continue;
  const page = (link.parent ?? '').replace(ORIGIN, '/').replace(buildDir + sep, '/');
  if (!found.has(link.url)) found.set(link.url, new Set());
  found.get(link.url).add(page);
}

const toCheck = [...found.keys()].filter((url) => !skipReason(url)).sort();
const skipped = found.size - toCheck.length;
const repoFileUrls = toCheck.filter((url) => REPO_FILE.test(url));
const networkUrls = toCheck.filter((url) => !REPO_FILE.test(url));

if (repoFileUrls.length < MIN_REPO_FILE_URLS || networkUrls.length < MIN_NETWORK_URLS) {
  console.error(
    `Found ${repoFileUrls.length} link(s) to this repository's files and ` +
      `${networkUrls.length} external URL(s) in ${buildDir}, below the ${MIN_REPO_FILE_URLS} ` +
      `and ${MIN_NETWORK_URLS} expected for this site. The crawl is misconfigured or the ` +
      'site was not built; treating this as a failure rather than a pass.',
  );
  process.exit(1);
}

// --- Check ------------------------------------------------------------------

// A host name that does not resolve is a dead link only where this machine
// resolves names itself. Behind a proxy (HTTPS_PROXY set) the local resolver may
// know only a few hosts and the proxy resolves the rest, and a machine with no
// resolver at all fails every name; in both cases a failed lookup says nothing
// about the link, and counts as UNKNOWN.
const behindProxy = Boolean(process.env.HTTPS_PROXY || process.env.https_proxy);
const canResolve =
  !behindProxy &&
  (await lookup('github.com').then(
    () => true,
    () => false,
  ));

async function hostResolves(hostname) {
  try {
    await lookup(hostname);
    return true;
  } catch (err) {
    // ENOTFOUND is "no such name"; EAI_AGAIN and the rest are a resolver that
    // could not answer.
    return err.code === 'ENOTFOUND' && canResolve ? false : null;
  }
}

// fetch connects directly and does not read HTTPS_PROXY. On a machine that
// reaches the network only through a proxy, a URL then ends as UNKNOWN, which
// is the outcome such a machine should give.
//
// Redirects are followed by hand, and only while each hop is the same address
// (see sameAddress); any other redirect is answered as MOVED with its target.
const MAX_HOPS = 5;

function sameAddress(a, b) {
  const strip = (u) => u.replace(/^https?:\/\//, '').replace(/\/$/, '');
  return strip(a) === strip(b);
}

async function request(url, method) {
  let current = url;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    const res = await fetch(current, {
      method,
      redirect: 'manual',
      headers: {'user-agent': USER_AGENT, accept: 'text/html,*/*'},
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Only the status is needed; do not download the page.
    await res.body?.cancel().catch(() => {});
    const location = res.headers.get('location');
    if (res.status < 300 || res.status >= 400 || !location) return {status: res.status};
    const target = new URL(location, current).href;
    if (!sameAddress(target, current)) return {status: res.status, movedTo: target};
    current = target;
  }
  return {status: 0, movedTo: current};
}

function classify({status, movedTo}) {
  if (movedTo) return 'MOVED';
  if (status === 404 || status === 410) return 'DEAD';
  if (status === 401 || status === 403 || status === 429 || status >= 500) return 'UNKNOWN';
  return 'OK';
}

async function checkOnce(url) {
  const repoFile = REPO_FILE.exec(url);
  if (repoFile) {
    const path = decodeURIComponent(repoFile[1]);
    return existsSync(resolve(repoRoot, path))
      ? {state: 'OK', detail: 'in this checkout'}
      : {state: 'DEAD', detail: 'no such file in this checkout'};
  }
  const resolves = await hostResolves(new URL(url).hostname);
  if (resolves === false) return {state: 'DEAD', detail: 'host name does not resolve', dns: true};
  try {
    let answer = await request(url, 'HEAD');
    // Many servers refuse or mishandle HEAD (405, 403, even 404). Whatever HEAD
    // says short of success, the answer to a GET is the one that counts.
    if (answer.status >= 400) answer = await request(url, 'GET');
    const detail = answer.movedTo ? `${answer.status} to ${answer.movedTo}` : String(answer.status);
    return {state: classify(answer), detail, reached: true};
  } catch (err) {
    const cause = err.cause?.code ?? err.cause?.message ?? err.name;
    return {state: 'UNKNOWN', detail: cause === 'TimeoutError' ? 'timeout' : String(cause)};
  }
}

// An UNKNOWN, or a name that did not resolve, is asked once more: a resolver
// can fail for a moment too.
async function check(url) {
  const first = await checkOnce(url);
  if (first.state !== 'UNKNOWN' && !first.dns) return first;
  await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
  return checkOnce(url);
}

const results = new Map();
let next = 0;
await Promise.all(
  Array.from({length: CONCURRENCY}, async () => {
    while (next < toCheck.length) {
      const url = toCheck[next++];
      results.set(url, await check(url));
    }
  }),
);

// --- Report -----------------------------------------------------------------

const byState = (state) => toCheck.filter((url) => results.get(url).state === state);
const dead = byState('DEAD');
const unknown = byState('UNKNOWN');
const moved = byState('MOVED');
const ok = byState('OK');
const reached = networkUrls.filter((url) => results.get(url).reached);

for (const url of unknown) {
  console.log(`could not check [${results.get(url).detail}] ${url}`);
}
for (const url of moved) {
  console.log(`moved [${results.get(url).detail}] ${url}`);
  for (const page of [...found.get(url)].sort()) console.log(`         found on ${page}`);
}
for (const url of dead) {
  console.error(`DEAD [${results.get(url).detail}] ${url}`);
  for (const page of [...found.get(url)].sort()) console.error(`         found on ${page}`);
}

console.log(
  `${toCheck.length} checked (${repoFileUrls.length} repository files, ${networkUrls.length} over ` +
    `the network, ${reached.length} of them answered by their server): ${ok.length} ok, ` +
    `${moved.length} moved, ${unknown.length} could not be checked, ${dead.length} dead ` +
    `(${skipped} skipped as examples or the site's own address).`,
);
if (dead.length > 0) process.exit(1);
if (reached.length === 0) {
  console.error(
    'No external URL got an answer from its server, so nothing was checked over the ' +
      'network. Run this where the network is reachable directly, without a proxy.',
  );
  process.exit(1);
}
