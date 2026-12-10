---
title: 'Find your way around the web client'
sidebar_label: 'Find your way around'
description: 'What the Home, Activity and Integrated classes pages show, where their numbers come from, and how the command palette and the guided tours help you move.'
# Diátaxis mode: how-to
---

The navigation rail on the left lists every page of the workspace. **Home**,
**Projects** and **Activity** sit at the top. The rest follow the order data moves
through Aran:

| Group | Pages |
| --- | --- |
| Connect | **Repositories**, **Datasets** |
| Integrate | **Alignments**, **Schema versions**, **Integrated classes** |
| Consume | **Data products**, **Query workbench** |

Your name at the bottom of the rail opens the account menu: **Edit Profile**,
**Change password**, **API Tokens**, **Organization**, **Administration** (owners
only) and **Logout**.

This page covers the pages no other guide describes, then the two ways to
move faster: the command palette and the guided tours.

## Home

Home answers two questions: what is in the workspace, and what is waiting on
you.

**The tiles** count what you can see: **projects**, **repositories** and
**datasets** in the projects you belong to (with how many datasets are
ready), and the **active schema** version of the project you are working
in, or *none*. Each project has a schema of its own and numbers its own
versions, so with no project chosen the tile says *choose a project*. The
server computes them on each visit; a tile that could not be read says
*couldn't load* instead of showing zero.

**Needs attention** lists what waits on a person, each row with a link to the
page that fixes it:

- a dataset or a data product that failed,
- a dataset whose source changed shape,
- a data product that is `STALE`,
- a compiled schema version nobody has promoted,
- a job that failed.

The list is computed from the current state, so there is nothing to dismiss: a
row goes away when its cause is fixed. The failed, changed and stale rows and
the unpromoted version cover only the projects you belong to. The failed jobs
also include jobs that are not tied to a project. Every member of the
organisation sees those, and one can concern a dataset of a project you are
not in. When the list is empty and everything could be checked, it says
*Nothing needs attention*.

**Set up your workspace** appears until the project you are working in has a
promoted schema. With several projects and none chosen, it stays and says so.
It has eight
steps: **Create a project**, **Connect a source**, **Add a dataset**, **Enroll
your datasets**, **Review alignments**, **Compile the schema**, **Promote the schema** (it
names the draft's version once there is one), and **Query and publish**. The server's own counts tick each step, and each
step's link opens the page where you do it, in your project.

Below them, **Projects** lists your projects and **Recent activity** shows the
newest lines of [Activity](#activity).

## Activity

**Activity** is the organisation's audit log, newest first, one sentence per
line. Nothing on it can be edited or removed.

Who sees what:

- **A member** sees the lines of the projects they belong to. Lines about
  people, roles and API tokens are not shown to them.
- **An owner** sees every line in the organisation.

Filter by **Kind** (**People and roles**, **API tokens**, **Projects**,
**Schema versions**, **Worksheets**; a member is not offered the first two),
**Person**, **Project**, and a **From** /
**To** date range. The filters are kept in the page address, so a filtered
view can be sent as a link. **Search the loaded events** searches only the
lines already loaded; the page loads 50 at a time, and **Load older events**
fetches the next 50.

Times show in your time zone; hover one for UTC. When your time zone is UTC,
the page says only that times are in UTC.

**Export CSV** downloads every line under the current filters, up to the
newest 10 000. Only owners see the button, and only a licence that includes
audit-log export enables it. See
[Licensing modes](../how-it-works/licensing-modes.md).

The log records only some actions. **What is recorded here**, under the list,
names them: members and roles, password resets, API tokens, projects and their
members, schema promotes and rollbacks, and worksheets. Creating or deleting
repositories, datasets and products, alignment decisions, compiles,
refreshes, and wrapper and constraint edits leave no line yet.

## Integrated classes

**Integrated classes** lists the classes of the active schema, the ones a
query can name. For each class it shows how many sources feed it, an estimated
row count and how many data products read it. The row estimate comes from the
sources' column profiles; it is not a count.

Click a class to open its page. It has four tabs:

- **Overview**: the class's IRI, the schema version, its row estimate, how many
  enforced constraints filter it, **What feeds it** (each source dataset, how
  it is read and how many properties it maps), and **Joins** (each join
  property to another class, with how far Aran trusts it). **Query it in the
  workbench** opens a new workbench tab with a query over the class.
- **Schema**: each property, its type, and the source columns that feed it.
- **Preview**: the first 100 rows. Opening the tab runs nothing; the button
  runs the query, which reads the sources at that moment.
- **Used by**: the data products, in projects you can see, that read the
  class.

The page reads the active schema only. A class that exists only in a draft is
not listed until the draft is promoted.

## The command palette

Press **Ctrl+K** (**⌘K** on a Mac) anywhere in the workspace. Type to search:

- **pages**, by name or by a word for them (for example *audit* finds
  **Activity**);
- **actions**: **Create project**, **Compile · Promote**, switch between the light and dark themes
  or follow the system theme, and **Sign out**;
- **objects** by name: datasets, integrated classes, data products,
  repositories, projects and saved worksheets.

Owners also find **Administration** here. Use the arrow keys to move and Enter
to open.

## Guided tours

Most pages have a short tour that points at the parts of the page. Click
**Guided tour** at the bottom of the navigation rail to start the tour of the
page you are on. Some tours follow the sample scenario of the
[walkthrough](./walkthrough.md), and say so in their first
step, so the names and counts they mention can differ from your workspace.

## Related

- [Using the web client](../reference/web-app.md): screen sizes, colour,
  number and date formats, copying.
- [Manage users, roles and project members](../use/manage-members.md): who sees which
  projects and lines.
- [Manage schema versions](../use/manage-schema-versions.md): the **Schema versions**
  page.
