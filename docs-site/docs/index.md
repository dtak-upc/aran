---
title: 'Aran documentation'
sidebar_label: 'Home'
slug: /
description: 'Documentation for Aran, a platform that derives a schema for each of your data sources, proposes how they join, and lets you query them together.'
# Diátaxis mode: explanation (orientation only: this page routes, it does not teach)
---

# Aran documentation

Aran connects to files, databases, object storage, Iceberg catalogs and Singer
taps. It derives a schema for each source, proposes how they join, and gives you
one versioned vocabulary to query. You can read the result over JDBC, REST,
Iceberg REST and MCP.

## Try it

```bash
git clone https://github.com/dtak-upc/aran
cd aran
docker compose -f compose.standalone.yml up --build
```

Open `http://localhost:8080` and sign in as `alice`. The first start prints
a one-time password for that account to the `aran-app` log
([how to find it](./run/standalone.md#the-first-run-administrator-password)).
Set `ARAN_ADMIN_PASSWORD` before the first start to choose it yourself.
[Install](./start-here/install.md) walks through these steps, and the
[walkthrough](./start-here/walkthrough.md) integrates three datasets in
about 45 minutes. To work on Aran's code, the
[quickstart](./start-here/quickstart.md) runs the developer stack from
source instead.

## Find what you need

| If you want to | Read |
| --- | --- |
| Understand what the platform is for | [What is Aran](./start-here/what-is-aran.md) |
| Understand the vocabulary the docs use | [Core concepts](./start-here/core-concepts.md) |
| Know what is tested and what is not | [Status and limitations](./reference/status.md) |
| Decide whether Aran fits | [Why Aran](./start-here/why-aran.md) |
| Write a query | [OQL tutorial](./oql/tutorial.md) |
| Understand how a query is planned and priced | [Typed columns and costing](./how-it-works/typed-columns-and-costing.md) |
| Connect a SQL client, notebook or agent | [Connect your tools](./tools/index.md) |
| Deploy an instance | [Run Aran standalone](./run/standalone.md) |
| Assemble a deployment yourself | [Production build and packaging](./run/production-build.md) |
| Look up a setting | [Configuration reference](./reference/configuration-reference.md) |
| Change the code | [Contributor guide](./contributing/index.md) |

## How the pages are organised

The sidebar is grouped by what you came to do:

- **Start here** says what Aran is and takes you from installing it to a first query across your sources.
- **Use Aran** has one task per page, in the order work happens: connect a source, derive and profile it, align and version the schemas, query, publish data products, and manage people and projects. Each section opens with a page that explains its stage.
- **Query language** teaches OQL with a tutorial, then describes it in full.
- **Connect your tools** covers JDBC, the Python SDK, MCP, Iceberg engines and the REST API.
- **Run Aran** is for whoever deploys and operates an instance. It starts with troubleshooting and known issues.
- **Reference** is for looking things up: terms, source kinds, settings, the web interface, and what has been tested.
- **How it works** explains why Aran behaves as it does, for when you want the design behind a task.
- **Contribute** is for changing Aran's code.

A task page links to the explanation behind it instead of repeating it.

The search box in the navigation bar searches the titles, headings and text of
every documentation page. It runs in your browser over an index built with the
site, so a query is not sent anywhere. The page of REST endpoints that the
[REST API reference](./tools/rest-api.md) links to is not in the index: open it and
use your browser's find on the page instead.
