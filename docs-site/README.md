# Aran documentation site

The published documentation for Aran, built with [Docusaurus](https://docusaurus.io/).
It is a separate npm workspace from `aran-web` and does not depend on the running
platform.

## Local development

```bash
cd docs-site
npm install
npm start            # http://localhost:3000, live reload
```

## The gate

A documentation change is finished when all five of these pass:

```bash
npm run build           # fails on any broken internal link or anchor
npm run check-links     # crawls the built site; fails on dead links or an empty crawl
npm run check-search    # fails when the search index leaves out a documentation page
npm run check-diagrams  # renders every page in Chromium; fails if a diagram did not draw
npm run check-prose     # fails on filler patterns, marketing words and em dash overuse
```

`npm run validate` runs them in sequence. `.github/workflows/docs.yml` runs the same
five on every push and every pull request, plus `npm run typecheck` (the site's
TypeScript). It then builds the site a second time with the published base path and
checks that build's links and search index too:

```bash
npx docusaurus clear
DOCS_BASE_URL=/aran/ npm run build -- --out-dir build-pages
DOCS_BASE_URL=/aran/ npm run check-links -- build-pages
DOCS_BASE_URL=/aran/ npm run check-search -- build-pages
```

Run `npx docusaurus clear` whenever `DOCS_BASE_URL` changes between two builds. The
bundler's cache keeps the asset paths inside the stylesheet (the font files) from the
previous build, and the link check then reports those fonts as broken.

That the committed OpenAPI snapshot still matches the service is checked by the Java
job of the `CI` workflow, after the test that generates a fresh one.

The diagram check needs a Chromium (`npx playwright install chromium`, or an
existing one found via `PLAYWRIGHT_BROWSERS_PATH`). Mermaid runs in the browser, so
a syntax error in a diagram is invisible to the other checks. For example, a
semicolon inside a sequence diagram's `Note` ends the Mermaid statement: the diagram
renders nothing while the build and the link check stay green.

## Writing rules

- One Diátaxis mode per page. Every page declares its mode in a front-matter
  comment (`# Diátaxis mode: tutorial | how-to | reference | explanation`). A how-to
  guide does not carry rationale essays; an explanation page does not carry numbered
  steps. When one needs the other, it links.
- Claims must trace to code. Do not document a capability without a file in this
  repository that implements it. "Connects and tests" and "can be ingested and queried"
  are different claims and must not be blurred.
- Plain and specific prose. Say what the software does in terms a reader can check,
  with no marketing adjectives and no filler. [Writing style](docs/contributing/writing-style.md) has the
  rules, and `npm run check-prose` enforces the mechanical ones.
- Quote front-matter scalars. Titles and descriptions frequently contain a
  colon, which is a YAML mapping separator. An unquoted one fails the build.

## Deployment

`.github/workflows/docs.yml` builds the site on every push and every pull request, and
publishes it to GitHub Pages (https://dtak-upc.github.io/aran/) on every push to `main`.
What it publishes is the build whose links it has just checked. Enable Pages
with "GitHub Actions" as the source in the repository settings. The build output is a
plain static directory, so it can also be served from any static host; set
`DOCS_SITE_URL` and `DOCS_BASE_URL` (the path prefix, `/` by default) at build time.

The footer names the release the site documents. The build reads it from the
`version = '…'` line of the repository's root `build.gradle`, so it needs the whole
repository checked out, and it fails if that line is missing. The site also uses the
app's fonts as they are, from `aran-web/src/fonts.css` and the font files beside it.
