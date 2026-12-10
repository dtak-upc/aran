import {existsSync} from 'node:fs';
import type {SidebarsConfig} from '@docusaurus/plugin-content-docs';

/**
 * The sidebar is grouped by what a reader came to do, and each page's address
 * names its group: /docs/start-here/, /docs/use/, /docs/oql/, /docs/tools/,
 * /docs/run/, /docs/reference/, /docs/how-it-works/ and /docs/contributing/.
 * A reader arrives with a job (start, do a task, write a query, connect a
 * tool, run an instance, look something up, understand the design, change the
 * code), not with a genre, so the groups follow the jobs. Inside a group each
 * page still belongs to one Diátaxis mode, declared in a front-matter comment:
 * Use Aran holds only task pages, each section opening with the page that
 * explains its stage; How it works holds only explanation.
 *
 * Every page appears here exactly once, in the order shown, so no page carries
 * sidebar_position. A page's label lives in its own sidebar_label; a category
 * names its label here. Pages that moved keep their old addresses through the
 * redirects in docusaurus.config.ts.
 */

// The rendered REST reference is a redocusaurus route, not a doc, and it only
// exists when the OpenAPI snapshot has been generated (see
// docs/tools/rest-api.md). Linking to it unconditionally would 404, and the link
// checker would rightly fail the build, on a checkout where the snapshot is
// absent. The REST API category always holds the operator page, so it is never
// empty either way.
const hasOpenApiSnapshot = existsSync('openapi/aran-api.json');
const restEndpoints = hasOpenApiSnapshot
  ? [{type: 'link' as const, label: 'REST endpoints', href: '/api/rest-endpoints/'}]
  : [];

const sidebars: SidebarsConfig = {
  docsSidebar: [
    'index',
    {
      type: 'category',
      label: 'Start here',
      collapsed: false,
      items: [
        'start-here/what-is-aran',
        'start-here/why-aran',
        'start-here/core-concepts',
        'start-here/install',
        'start-here/walkthrough',
        'start-here/find-your-way-around',
        'start-here/quickstart',
      ],
    },
    {
      type: 'category',
      label: 'Use Aran',
      collapsed: false,
      link: {type: 'doc', id: 'use/index'},
      items: [
        {
          type: 'category',
          label: 'Connect a source',
          link: {type: 'doc', id: 'use/connect'},
          items: ['use/register-a-data-repository', 'use/query-a-database-live'],
        },
        {
          type: 'category',
          label: 'Derive and profile',
          link: {type: 'doc', id: 'use/derive-and-profile'},
          items: ['use/bootstrap-and-profile-a-dataset', 'use/write-wrapper-sql'],
        },
        {
          type: 'category',
          label: 'Align and version',
          link: {type: 'doc', id: 'use/align-and-version'},
          items: [
            'use/run-join-discovery',
            'use/align-and-integrate-schemas',
            'use/integrate-incrementally',
            'use/manage-schema-versions',
            'use/configure-denial-constraints',
          ],
        },
        {
          type: 'category',
          label: 'Query',
          link: {type: 'doc', id: 'use/query'},
          items: ['use/export-query-results'],
        },
        {
          type: 'category',
          label: 'Publish data products',
          link: {type: 'doc', id: 'use/serve'},
          items: ['use/create-a-data-product'],
        },
        'use/manage-members',
      ],
    },
    {
      type: 'category',
      label: 'Query language',
      link: {type: 'doc', id: 'oql/index'},
      items: [
        'oql/tutorial',
        'oql/syntax-reference',
        'oql/cookbook',
        'oql/cheat-sheet',
        'oql/sql-fallback',
        'oql/workbench',
      ],
    },
    {
      type: 'category',
      label: 'Connect your tools',
      link: {type: 'doc', id: 'tools/index'},
      items: [
        'tools/jdbc',
        'tools/python-sdk',
        'tools/mcp',
        'tools/iceberg',
        {
          type: 'category',
          label: 'REST API',
          link: {type: 'doc', id: 'tools/rest-api'},
          items: [...restEndpoints, 'tools/invoke-a-capability-operator'],
        },
      ],
    },
    {
      type: 'category',
      label: 'Run Aran',
      items: [
        'run/troubleshooting',
        'run/known-issues',
        'run/standalone',
        'run/backup-and-upgrade',
        'run/production-build',
        'run/license-configuration',
      ],
    },
    {
      type: 'category',
      label: 'Reference',
      items: [
        'reference/glossary',
        {
          type: 'category',
          label: 'Source kinds',
          link: {type: 'doc', id: 'reference/source-kinds/index'},
          items: [
            'reference/source-kinds/file-uploads',
            'reference/source-kinds/relational-databases',
            'reference/source-kinds/object-storage',
            'reference/source-kinds/iceberg-rest-catalogs',
            'reference/source-kinds/singer-taps',
          ],
        },
        'reference/configuration-reference',
        'reference/error-codes',
        'reference/web-app',
        'reference/temporal-types',
        'reference/status',
      ],
    },
    {
      type: 'category',
      label: 'How it works',
      items: [
        'how-it-works/architecture',
        'how-it-works/bootstrapping-and-the-schema-graph',
        'how-it-works/bootstrapping-methods',
        'how-it-works/wrapper-fields',
        'how-it-works/query-pipeline',
        {
          type: 'category',
          label: 'Query optimisation',
          link: {type: 'doc', id: 'how-it-works/query-optimisation'},
          items: [
            'how-it-works/typed-columns-and-costing',
            'how-it-works/wrapper-optimisation',
            'how-it-works/referential-evidence',
          ],
        },
        'how-it-works/denial-constraints',
        {
          type: 'category',
          label: 'Reading sources live',
          link: {type: 'doc', id: 'how-it-works/federated-access'},
          items: ['how-it-works/federated-execution-and-placement'],
        },
        'how-it-works/virtual-data-products',
        'how-it-works/multi-tenancy',
        'how-it-works/licensing-modes',
        'how-it-works/driver-resolution',
      ],
    },
    {
      type: 'category',
      label: 'Contribute',
      link: {type: 'doc', id: 'contributing/index'},
      items: [
        'contributing/module-layout',
        'contributing/design-rules',
        'contributing/build-and-test',
        'contributing/docker-compose',
        'contributing/write-a-new-operator',
        'contributing/comment-philosophy',
        'contributing/branching-and-merge-gate',
        'contributing/releasing',
        'contributing/e2e-suite',
        'contributing/python-sidecar-security',
        'contributing/writing-style',
      ],
    },
  ],
};

export default sidebars;
