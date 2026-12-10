import {existsSync, readFileSync} from 'node:fs';
import {themes as prismThemes} from 'prism-react-renderer';
import type {Config, PresetConfig} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

// This runs in Node.js - Don't use client-side code here (browser APIs, JSX...)

// Published on GitHub Pages under the repository's path: the deploy job in
// .github/workflows/docs.yml builds with DOCS_BASE_URL=/aran/. Every other build —
// local, and the gate's link and diagram checks — serves the site from the root.
const siteUrl = process.env.DOCS_SITE_URL ?? 'https://dtak-upc.github.io';
const baseUrl = process.env.DOCS_BASE_URL ?? '/';

const githubRepo = 'https://github.com/dtak-upc/aran';

// The footer names the release the site documents. The root build.gradle is the
// one place the repository declares it (every module inherits it), so a release
// bump moves the site without a second edit. A build that cannot find it fails
// rather than publish a site that names no version.
const gradleVersion = /^\s*version\s*=\s*'([^']+)'/m.exec(readFileSync('../build.gradle', 'utf8'));
if (!gradleVersion) {
  throw new Error('[aran-docs] No version = \'…\' line in ../build.gradle; the footer needs it.');
}
const productVersion = gradleVersion[1];

// The API reference renders a committed OpenAPI snapshot, so building the docs
// never needs a running backend. Registering the preset only when the snapshot is
// present keeps a local checkout without one building, with a warning. In CI
// (CI=true or GITHUB_ACTIONS=true, both of which GitHub Actions sets; CI=false
// is a local build) a missing snapshot fails the
// build instead: docs/tools/rest-api.md says the reference exists, and the build job
// of .github/workflows/docs.yml is the one whose output the deploy job publishes,
// so a warning there would publish a site whose REST reference is missing. That
// the snapshot is current is checked by the Java job of the CI workflow.
const openApiSpec = 'openapi/aran-api.json';
const hasOpenApiSnapshot = existsSync(openApiSpec);

const isCi = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';

if (!hasOpenApiSnapshot && isCi) {
  throw new Error(
    `[aran-docs] No ${openApiSpec}. A CI build fails without it, because the site ` +
      'would be published without the REST reference that docs/tools/rest-api.md describes. ' +
      'Commit the snapshot: from the repository root run ' +
      "./gradlew :aran-application:test --tests '*OpenApiGenerationTest', then, in docs-site, " +
      'node scripts/openapi-sync.mjs --write.',
  );
}

if (!hasOpenApiSnapshot) {
  console.warn(
    `[aran-docs] No ${openApiSpec} — the REST reference will be absent from this build.\n` +
      '           Generate it with, from the repository root:\n' +
      "             ./gradlew :aran-application:test --tests '*OpenApiGenerationTest'\n" +
      '           then, in docs-site:\n' +
      '             node scripts/openapi-sync.mjs --write',
  );
}

const redocPreset: PresetConfig[] = hasOpenApiSnapshot
  ? [
      [
        'redocusaurus',
        {
          specs: [{id: 'aran-api', spec: openApiSpec, route: '/api/rest-endpoints/'}],
          // Title, description and hidden host for the rendered page; the snapshot
          // itself stays exactly as the service generated it.
          config: 'redocly.yaml',
          // The brand primaries of src/css/custom.css, one per colour mode.
          theme: {primaryColor: '#6d28d9', primaryColorDark: '#a78bfa'},
        },
      ],
    ]
  : [];

// Every page that moved when the sidebar was regrouped by what a reader came
// to do, old id to new id. Web client builds already deployed, bookmarks and
// other sites link to the old addresses, and GitHub Pages has no server-side
// redirects, so each old address keeps a page that forwards to the new one
// (query string and anchor included). Keep these permanently. A redirect never
// carries a fragment in its target, because the plugin then stops forwarding
// the reader's own anchor.
const movedPages: Record<string, string> = {
  'overview/what-is-aran': 'start-here/what-is-aran',
  'overview/why-aran': 'start-here/why-aran',
  'overview/core-concepts': 'start-here/core-concepts',
  'getting-started/install': 'start-here/install',
  'getting-started/quickstart': 'start-here/quickstart',
  'getting-started/walkthrough': 'start-here/walkthrough',
  'how-to/find-your-way-around': 'start-here/find-your-way-around',
  'getting-started/web-app': 'reference/web-app',
  'capabilities/index': 'use/index',
  'capabilities/connect': 'use/connect',
  'how-to/register-a-data-repository': 'use/register-a-data-repository',
  'how-to/query-a-database-live': 'use/query-a-database-live',
  'capabilities/derive-and-profile': 'use/derive-and-profile',
  'how-to/bootstrap-and-profile-a-dataset': 'use/bootstrap-and-profile-a-dataset',
  'how-to/write-wrapper-sql': 'use/write-wrapper-sql',
  'capabilities/align-and-version': 'use/align-and-version',
  'how-to/run-join-discovery': 'use/run-join-discovery',
  'how-to/align-and-integrate-schemas': 'use/align-and-integrate-schemas',
  'how-to/integrate-incrementally': 'use/integrate-incrementally',
  'how-to/manage-schema-versions': 'use/manage-schema-versions',
  'how-to/configure-denial-constraints': 'use/configure-denial-constraints',
  'capabilities/query': 'use/query',
  'how-to/export-query-results': 'use/export-query-results',
  'capabilities/serve': 'use/serve',
  'how-to/create-a-data-product': 'use/create-a-data-product',
  'how-to/manage-members': 'use/manage-members',
  'programmatic-access/index': 'tools/index',
  'programmatic-access/jdbc': 'tools/jdbc',
  'programmatic-access/python-sdk': 'tools/python-sdk',
  'programmatic-access/mcp': 'tools/mcp',
  'programmatic-access/iceberg': 'tools/iceberg',
  'api/index': 'tools/rest-api',
  'how-to/invoke-a-capability-operator': 'tools/invoke-a-capability-operator',
  'programmatic-access/temporal-types': 'reference/temporal-types',
  'administration/troubleshooting': 'run/troubleshooting',
  'overview/known-issues': 'run/known-issues',
  'administration/standalone': 'run/standalone',
  'administration/backup-and-upgrade': 'run/backup-and-upgrade',
  'administration/production-build': 'run/production-build',
  'administration/license-configuration': 'run/license-configuration',
  'administration/docker-compose': 'contributing/docker-compose',
  'administration/configuration-reference': 'reference/configuration-reference',
  'overview/glossary': 'reference/glossary',
  'overview/status': 'reference/status',
  'repositories/index': 'reference/source-kinds/index',
  'repositories/file-uploads': 'reference/source-kinds/file-uploads',
  'repositories/relational-databases': 'reference/source-kinds/relational-databases',
  'repositories/object-storage': 'reference/source-kinds/object-storage',
  'repositories/iceberg-rest-catalogs': 'reference/source-kinds/iceberg-rest-catalogs',
  'repositories/singer-taps': 'reference/source-kinds/singer-taps',
  'overview/architecture': 'how-it-works/architecture',
  'deep-dives/bootstrapping-and-the-schema-graph': 'how-it-works/bootstrapping-and-the-schema-graph',
  'deep-dives/bootstrapping-methods': 'how-it-works/bootstrapping-methods',
  'deep-dives/wrapper-fields': 'how-it-works/wrapper-fields',
  'deep-dives/query-pipeline': 'how-it-works/query-pipeline',
  'query-engine/index': 'how-it-works/query-optimisation',
  'query-engine/typed-columns-and-costing': 'how-it-works/typed-columns-and-costing',
  'query-engine/wrapper-optimisation': 'how-it-works/wrapper-optimisation',
  'query-engine/referential-evidence': 'how-it-works/referential-evidence',
  'query-engine/denial-constraints': 'how-it-works/denial-constraints',
  'capabilities/federated-access': 'how-it-works/federated-access',
  'query-engine/federated-execution-and-placement': 'how-it-works/federated-execution-and-placement',
  'deep-dives/virtual-data-products': 'how-it-works/virtual-data-products',
  'deep-dives/multi-tenancy': 'how-it-works/multi-tenancy',
  'deep-dives/licensing-modes': 'how-it-works/licensing-modes',
  'deep-dives/driver-resolution': 'how-it-works/driver-resolution',
  'how-to/write-a-new-operator': 'contributing/write-a-new-operator',
};

// An index page's route ends in a slash; its old address is written without
// one, which writes <dir>/index.html and so serves both forms. Both ends are
// written without the base URL: the plugin writes the file under the build
// root and prefixes the target with the base URL itself.
const docRoute = (id: string): string =>
  id.endsWith('/index') ? `/docs/${id.slice(0, -'index'.length)}` : `/docs/${id}`;
const movedPageRedirects = Object.entries(movedPages).map(([from, to]) => ({
  from: docRoute(from).replace(/\/$/, ''),
  to: docRoute(to),
}));

const config: Config = {
  title: 'Aran',
  tagline: 'Query data sources that were never designed to fit together.',
  favicon: 'img/favicon.svg',

  future: {
    v4: true,
  },

  url: siteUrl,
  baseUrl,

  clientModules: ['./src/clientModules/prismInstances.js'],

  // The site loads every image from itself. Redoc's sidebar draws its maker's
  // logo from cdn.redoc.ly with no setting to turn it off, which would tell
  // another host about every reader of the REST reference; this refuses that
  // request in the browser, and Redoc then leaves the logo out.
  headTags: [
    {
      tagName: 'meta',
      attributes: {'http-equiv': 'Content-Security-Policy', content: "img-src 'self' data: blob:"},
    },
  ],

  organizationName: 'dtak-upc',
  projectName: 'aran',

  // A broken internal link is a build failure, not a warning — the milestone
  // gate depends on this being fatal.
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',

  i18n: {
    defaultLocale: 'en',
    locales: ['en'],
  },

  markdown: {
    mermaid: true,
    hooks: {
      onBrokenMarkdownLinks: 'throw',
    },
  },

  plugins: [['@docusaurus/plugin-client-redirects', {redirects: movedPageRedirects}]],

  themes: [
    '@docusaurus/theme-mermaid',
    // Search runs in the reader's browser over an index written at build time:
    // no search service, no key and nothing sent anywhere. Only the docs are
    // indexed; the REST reference lives outside /docs and is not.
    [
      '@easyops-cn/docusaurus-search-local',
      {
        indexDocs: true,
        indexBlog: false,
        indexPages: false,
        docsRouteBasePath: '/docs',
        language: ['en'],
        // The index file name carries a hash of its content, so a browser that
        // cached an older index never pairs it with a newer build.
        hashed: 'filename',
        highlightSearchTermsOnTargetPage: true,
        searchResultLimits: 10,
      },
    ],
  ],

  presets: [
    [
      'classic',
      {
        docs: {
          sidebarPath: './sidebars.ts',
          // The landing page owns '/', so the docs live under '/docs'. Everything
          // that links into them — navbar, footer, README — carries that prefix;
          // doc-to-doc links are relative .md paths and resolve on their own.
          routeBasePath: '/docs',
          editUrl: `${githubRepo}/tree/main/docs-site/`,
        },
        blog: false,
        theme: {
          customCss: './src/css/custom.css',
        },
        sitemap: {
          lastmod: 'date',
          changefreq: 'weekly',
        },
      } satisfies Preset.Options,
    ],
    ...redocPreset,
  ],

  themeConfig: {
    // The picture a chat or a social network shows beside a link to any page (1200 x 630).
    image: 'img/aran-social-card.png',
    colorMode: {
      respectPrefersColorScheme: true,
    },
    docs: {
      sidebar: {
        hideable: true,
      },
    },
    mermaid: {
      options: {
        // Mermaid's default shrinks a diagram to the width of its container,
        // which turns a wide sequence diagram into unreadable 5px text. Render
        // at natural size instead and let the container scroll (see custom.css).
        flowchart: {useMaxWidth: false},
        sequence: {useMaxWidth: false},
      },
    },
    navbar: {
      title: 'Aran',
      logo: {
        alt: 'Aran',
        src: 'img/logo.svg',
      },
      items: [
        {
          type: 'docSidebar',
          sidebarId: 'docsSidebar',
          position: 'left',
          label: 'Documentation',
        },
        {
          to: '/docs/start-here/install',
          label: 'Install',
          position: 'left',
        },
        {
          to: '/docs/oql/',
          label: 'OQL',
          position: 'left',
        },
        {
          href: githubRepo,
          label: 'GitHub',
          position: 'right',
        },
      ],
    },
    footer: {
      style: 'dark',
      links: [
        {
          title: 'Start here',
          items: [
            {label: 'What is Aran', to: '/docs/start-here/what-is-aran'},
            {label: 'Install', to: '/docs/start-here/install'},
            {label: 'Quickstart (from source)', to: '/docs/start-here/quickstart'},
          ],
        },
        {
          title: 'Use',
          items: [
            {label: 'Use Aran', to: '/docs/use/'},
            {label: 'Query language', to: '/docs/oql/'},
            {label: 'Connect your tools', to: '/docs/tools/'},
          ],
        },
        {
          title: 'Reference',
          items: [
            {label: 'Source kinds', to: '/docs/reference/source-kinds/'},
            {label: 'Status and limitations', to: '/docs/reference/status'},
          ],
        },
        {
          title: 'Project',
          items: [
            {label: 'Contributor guide', to: '/docs/contributing/'},
            {label: 'Changelog', href: `${githubRepo}/blob/main/CHANGELOG.md`},
            {label: 'GitHub', href: githubRepo},
          ],
        },
      ],
      // Raw HTML, so the status link carries the base URL itself.
      copyright:
        `Aran ${productVersion} · <a href="${githubRepo}/blob/main/LICENSE">Apache-2.0</a> · ` +
        `Research preview: <a href="${baseUrl}docs/reference/status">what works today</a><br/>` +
        `Universitat Politècnica de Catalunya (DTAK). Docs built with Docusaurus.`,
    },
    prism: {
      theme: prismThemes.github,
      darkTheme: prismThemes.dracula,
      additionalLanguages: ['java', 'sql', 'bash', 'yaml', 'json', 'python', 'properties'],
    },
  } satisfies Preset.ThemeConfig,
};

export default config;
