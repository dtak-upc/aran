// Check that the built site carries a search index that covers its pages.
//
// Search runs in the reader's browser over an index the build writes. A
// misconfigured plugin does not fail the build: it writes an empty index, or
// none, and the search box then answers every query with nothing. So this
// counts the documentation pages in the build (every page that renders a doc,
// marked by the theme's `theme-doc-markdown` class) and fails when the index
// leaves one of them, or its text, out, when there are implausibly few of them, or when the
// site's scripts do not load the index file that is there.
//
//   node scripts/check-search.mjs [build-dir]      (default: build)
//
// For a build made with DOCS_BASE_URL (the published site), set the same
// variable here: the index names pages under that base.
import {existsSync, readdirSync, readFileSync} from 'node:fs';
import {join, relative, resolve, sep} from 'node:path';

const buildDir = resolve(process.argv[2] ?? 'build');
const baseUrl = process.env.DOCS_BASE_URL ?? '/';

function fail(message) {
  console.error(`check-search: ${message}`);
  process.exit(1);
}

function walk(dir) {
  return readdirSync(dir, {withFileTypes: true}).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? walk(path) : [path];
  });
}

// The index file's name carries a hash, so a browser never pairs a cached
// index with a newer build.
if (!existsSync(buildDir)) {
  fail(`no build at ${buildDir}; run npm run build first`);
}
const indexFiles = readdirSync(buildDir).filter((name) => /^search-index.*\.json$/.test(name));
if (indexFiles.length !== 1) {
  fail(`expected one search-index-<hash>.json in ${buildDir}, found ${indexFiles.length}: ${indexFiles.join(', ')}`);
}
const indexFile = indexFiles[0];
const hash = /^search-index-([0-9a-f]{8})\.json$/.exec(indexFile)?.[1];
if (!hash) {
  fail(`${indexFile} has no content hash in its name`);
}

// The scripts name the file as search-index{dir}-<hash>.json, so the hash is
// what ties the index on disk to the code that fetches it.
const scripts = walk(join(buildDir, 'assets', 'js')).filter((path) => path.endsWith('.js'));
if (!scripts.some((path) => readFileSync(path, 'utf8').includes(`-${hash}.json`))) {
  fail(`no script in ${buildDir}/assets/js loads ${indexFile}`);
}

// The plugin writes one list of documents per kind (titles, headings,
// descriptions, keywords, content); every entry in each carries its page's URL.
let parts;
try {
  parts = JSON.parse(readFileSync(join(buildDir, indexFile), 'utf8'));
} catch (error) {
  fail(`${indexFile} is not JSON: ${error.message}`);
}
if (!Array.isArray(parts) || parts.length === 0) {
  fail(`${indexFile} holds no document lists`);
}
const indexed = new Set(parts.flatMap((part) => part.documents ?? []).map((doc) => doc.u));

// The lists come in the plugin's fixed order (titles, headings, descriptions,
// keywords, content), so the fifth is the one with the pages' text. A page
// whose title is indexed and whose text is not is found by its name only, so
// each page must be in this list too, and an empty list fails the run.
const CONTENT_LIST = 4;
const contentDocs = parts[CONTENT_LIST]?.documents ?? [];
if (contentDocs.length === 0 || !contentDocs.every((doc) => typeof doc.t === 'string')) {
  fail(`${indexFile} holds no page text: its content list (the fifth) is missing or empty`);
}
const withText = new Set(contentDocs.map((doc) => doc.u.replace(/\/$/, '') || '/'));

// Every rendered documentation page, as the URL the index uses for it.
const docPages = walk(buildDir)
  .filter((path) => path.endsWith('.html'))
  .filter((path) => readFileSync(path, 'utf8').includes('theme-doc-markdown'))
  .map((path) => {
    const route = relative(buildDir, path).split(sep).join('/').replace(/(^|\/)index\.html$/, '').replace(/\.html$/, '');
    return (baseUrl + route).replace(/\/$/, '') || '/';
  });

const floor = docPages.length;
if (floor < 50) {
  fail(`found only ${floor} documentation pages in ${buildDir}; is it a full build?`);
}

// The floor is every documentation page: a page the reader can open and the
// search box cannot find is a gap, and counting only the index's own entries
// would pass a build whose index names pages under another base URL.
const normalised = new Set([...indexed].map((url) => url.replace(/\/$/, '') || '/'));
const missing = docPages.filter((url) => !normalised.has(url) || !withText.has(url));
const found = floor - missing.length;
if (found < floor) {
  fail(
    `the index covers ${found} of the ${floor} documentation pages built, with their text. ` +
      `Not indexed, or indexed without text: ${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''}`,
  );
}

console.log(`OK — ${indexFile} covers all ${floor} documentation pages (${normalised.size} pages indexed).`);
