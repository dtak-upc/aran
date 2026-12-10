---
title: 'Align and integrate schemas across sources'
sidebar_label: 'Align and integrate schemas'
description: 'Map source properties onto global properties, group them into integrated classes, and promote the result.'
# Diátaxis mode: how-to
---

Use this page when two or more enrolled sources describe the same things and
you want to query them as one schema. You declare alignments between their
properties and classes, compile them into a draft schema, and promote the
draft so OQL queries can use it.

## Before you start

Open **Alignments** and select the project.

Driving this over the API needs a **`FULL`** token, because none of these
routes is on the READ allowlist.

## How the page is laid out

The page is four stages, shown as tabs, one at a time. The stage you are on
is in the address (`?stage=`), so a reload or a shared link opens it again.

| Stage | What it holds |
| --- | --- |
| **Enroll** | Every dataset of the project, and whether this model compiles it. **Enroll**, **Enroll selected** and **Remove…** are here. |
| **Align** | The two schemas side by side, the alignment form, join discovery, and the accepted alignments. |
| **Review** | Every suggested alignment, with its evidence, to accept or reject — one at a time or in bulk. |
| **Compile · Promote** | A **Check** of what a rebuild would produce, the rebuild itself, what the draft changes, and the promote. |

## Enrol the sources

Enrolling puts a dataset in the project's integration model: a rebuild
compiles exactly the enrolled datasets. **Choosing a dataset in a picker does
not enrol it** — it only shows you its schema. A dataset is enrolled when
you:

- click **Enroll** beside it in the **Enroll** stage;
- tick it, with any others, in the **Enroll** stage and click **Enroll
  selected**;
- click **Enroll in model** beside its schema in the **Align** stage;
- add the first alignment that needs it. The form then says which datasets
  it enrolled; or
- click **Enroll in model** on its **Wrapper** tab — see
  [Write wrapper SQL](./write-wrapper-sql.md).

In the **Enroll** stage nothing is ticked for you: every enrolled dataset is
read at each rebuild, so each one is a choice. A box can be ticked only for a
dataset that is not enrolled and whose bootstrap has finished; a box that
cannot be ticked says why to a screen reader. The box above the table ticks
every dataset ready to enrol. **Enroll selected** sends the datasets one at
a time, in the table's order, and lists each with its outcome: enrolled with
its number of source classes, or the reason it was not. A dataset whose
schema is not there yet reads "has no schema yet: its bootstrap has not
finished or failed." The ones that were enrolled lose their tick, and the
ones that failed keep it, so **Enroll selected** tries them again. When at
least one was enrolled, the summary ends with a link to **Compile · Promote**,
because a rebuild is what compiles them. If you change project during a run,
the run stops: nothing more is sent, and no dataset is enrolled in the
project you moved to.

**Remove…** in the **Enroll** stage takes a dataset out of the model again,
after a confirmation that counts what it reaches. The dataset itself is
kept. Its classes leave the next rebuild, its edited wrappers are discarded,
and the accepted alignments that use it stay but are left out of that
rebuild.

## How the alignment surface works

The **Align** stage has two source selectors. Each one shows that source's
schema as a **graph** or as a **list**; the toggle above it switches between
the two. Pick an element by clicking its node in the graph or its row in the
list. The list has a search box and every element, so use it on a large
schema: the graph draws classes and relationships first and leaves properties
out past 40 nodes, with a **Draw all *N*** link. The selected element on each side
becomes one half of the alignment. Once both sides have one, the kind and
label controls become enabled, and the kind list offers only the kinds that
pair of elements admits.

Two behaviours to expect:

- Join discovery does not run when you choose two sources. Click
  **Auto-Infer Join Alignments** when you want candidates.
- A source cannot align with itself. Choosing a dataset on one side
  disables it on the other, so to switch both sides, clear them first.

:::note[Two elements can look identical]
A label is the element IRI's last segment. A JSON source with a top-level
`title` and a nested `conference.title` has two elements labelled `title`.
The list writes out the path of each element whose name another one shares.
In the graph, click a node and read its IRI in the selected-element panel:
the nested property has an extra path segment.
:::

## Add an alignment

1. Click the property in the left schema, under **Dataset A**.
2. Click the property in the right schema, under **Dataset B**.
3. Choose the kind in the list beside the label box.
4. Type the label in **Integrated concept label**. A join needs two more
   controls: **Relationship name**, and the direction
   (`A → B (Left to Right)` or `B → A (Right to Left)`).
5. Read the sentence under the form. It says what the alignment will do to
   the names OQL uses: a new class or property and the name it is queried
   as, a join into one that exists, or a merge that renames two. It is a
   preview from the accepted alignments; the **Check** and the compile
   decide. When the label is refused, the sentence says by whom. The server
   refuses, when you add it, a label an accepted alignment of the same kind
   already uses over unrelated elements; the compile refuses a new class or
   property whose name any integrated class or property already has.
6. Click **Add Alignment**. The button stays disabled until both
   elements are selected and the label is non-blank.
7. Confirm a new row appears in the list of accepted alignments.

If the pair is already waiting in **Review** (a join that
**Auto-Infer Join Alignments** kept, or a suggestion), **Add Alignment** accepts that suggestion under the label you typed instead of
adding a second row, and the note under the form says so. A pair you rejected
earlier is accepted the same way. Only an accepted alignment of the same kind
between the same two elements is refused as a duplicate.

The direction decides which class is the traversal's
domain and which its range, and which column is the join's left and right
key.

A relationship name belongs to one join. Two join alignments may share one
only when they share the label too and connect the same two classes in the
same direction, which is how several sources of one class sit on the same
join. Any other join that takes a relationship name already in use is
refused: when you add or accept it, if its label differs; at the **Check**
and the compile, if its label is the same and its classes or direction are
not. Give it a relationship name of its own.

### The four kinds

| Kind | Use it for | The label becomes |
| --- | --- | --- |
| `class` | Declaring two source classes are the same thing | **The integrated class's name** |
| `datatype` | Two properties holding the same value | The global property's name |
| `object` | A reference from one class to another | The property's name |
| `join` | A key relationship you will traverse in OQL | The relationship name in `-[…]->` |

The class alignment's label is the name you write in OQL. Aran does not
derive it from any dataset name.

If a class is reached *only* through a join alignment, Aran creates an
integrated class for it automatically, named `Int_<sourceClassLocalName>`,
with any character a query cannot write bare — a `.` or a `-` — written as
`_`.
For example, aligning `author_id` and `researcher_id` as a join gives you
something like `Int_researchers`, not the label you chose. Check the real
names in the workbench catalog.

### Mapping status

A mapping carries a status: `SUGGESTED`, `ACCEPTED`, or `REJECTED`. **Only
`ACCEPTED` mappings count** toward the compiled schema. Mappings you add by
hand are accepted.

Suggestions wait in the **Review** stage. Each row shows the two elements,
the score of each method that proposed it, and the label it will be accepted
as, which you can edit. Tick rows to accept or reject several at once, and
type a reason to keep on each one you decide. A row the server refuses stays,
with the server's reason on it. Accepting enrols any dataset the row needs,
and the line above the list says which.

A rejected suggestion is kept as rejected: neither
**Auto-Infer Join Alignments** nor **Suggest Property Alignments** proposes that pair again. Rejecting several
at once asks first. **Rejected (N)**, above the list, shows every rejected
pair with its reason; **Return to review** puts one back in the queue. The
reason a decision kept is shown under the alignment in the accepted list.

Over the API, change a status with
`PATCH /api/projects/{id}/model/mappings/{mappingId}` and the body
`{"status": "ACCEPTED", "label": "…", "comment": "…"}` — `label` and
`comment` are optional. Changing the label of an alignment a promoted rebuild
already applied marks the model as needing a full rebuild: the label is the
integrated name, and only a rebuild mints the new one.

### The packed label, if you call the API directly

The UI packs a join's three fields into one string before sending:
`label|relationship|direction`, where direction is `forward` or
`backward`. Anyone POSTing `/api/projects/{id}/model/mappings` must build
that string themselves:

```json
{ "kind": "join",
  "sourceIri": "…author_id", "targetIri": "…researcher_id",
  "label": "authored|hasAuthor|forward" }
```

A label with no `|` still works: the relationship then defaults to
`<label>_join` and the direction to `forward`. An accepted
[join-discovery](./run-join-discovery.md) candidate gets that default unless
you type a relationship name or change the direction on its row.

## Union two sources into one class

1. Align the two source **classes** with kind `class` and the same label.
2. Align each pair of matching properties with kind `datatype`.

Rows from both sources then come back under that one class.

A property that only one source has needs no alignment. It appears in the
integrated view, and it is null for rows from the other source.

Two shapes are refused, when you add or accept the alignment and again by
the **Check** and the compile:

- **Two classes of one dataset in one integrated class.** A JSON file with
  two arrays of objects, such as `authors` and `reviewers`, gives a dataset
  with two classes. Aligning both into one class, directly or through a
  third source's class, is refused: *'papers.authors' and 'papers.reviewers'
  are both classes of dataset 'papers', and one integrated class cannot take
  two classes of one dataset in this release.* Give each its own integrated
  class.
- **Two columns of one source class in one integrated property.** The
  integrated class has one column for the property, so it can take one column
  of each source class. Aligning `first_name` and `last_name` of one class
  both with `name` is refused, naming both columns. Align one of them, or
  give the other a property of its own. A join's label names a property too,
  so a join whose label is `name` and whose key is `last_name` of that class
  is refused by the **Check** and the compile, and so is a join of a class
  with itself.

## Define a join

Align the two key properties with kind `join`. This needs a
**Relationship name** and a direction as well as a label. The relationship is what you
traverse:

```
FROM IPaper -[hasAuthor]-> IResearcher
```

The join property records both class IRIs and both key columns. The planner
uses them directly. You never write the join condition in OQL.

## Compile and promote

Open the **Compile · Promote** stage.

1. **Check** runs when the stage opens, and again when you click it. It runs
   the integration a rebuild would run, without writing anything, and lists
   the integrated classes with the names OQL will use, and the sources under
   each. It also lists every accepted alignment the compile would leave out,
   with the reason. When a class alignment would let it apply, and the two
   classes come from two different datasets (the **Align** stage pairs two
   datasets), the reason names them and offers to align them. Before the
   integration, the Check also refuses what the rebuild itself would refuse
   first: an edited wrapper that reads a column its source has lost, and a
   dataset of another project in the model. While a rebuild
   runs, the Check waits and runs once it ends. Over the API:
   `POST /api/projects/{id}/model/validate`.
2. **Rebuild draft schema (N sources)** compiles every enrolled source into a
   `DRAFT` schema version. This can take a minute or two. The draft then shows
   what it changes against the active schema, and any alignment it left out,
   with its reason.
   One compile of a model runs at a time. While one is running, another
   rebuild or **Add without re-reading the others** of the same model is
   refused with `409` and the error code `COMPILE_ALREADY_RUNNING`; the body's
   `jobId` names the running compile, and the page follows that job instead.
   A rebuild the server refuses shows **Integration Failed** (see
   [When a rebuild is refused](#when-a-rebuild-is-refused)).
3. **Promote v*N* (this project)…** makes the draft the project's active
   schema, after a confirmation that lists the classes it adds, removes and
   changes against the current one, and, under **What this takes with it**,
   what the promote does to the project's data products and enforced rules
   (see [Promote a draft](./manage-schema-versions.md#promote-a-draft)). You
   stay on the stage, which says **v*N* is live now.** with
   **Query it in the workbench** and **See v*N* in Schema versions**.
   A draft the server would not promote, because it was already promoted or a
   newer compile replaced it, keeps its button disabled with the reason beside it.

Each project has a schema of its own, so a promote replaces this project's
active schema and no other. Another project's classes are never in your draft
and never in the way of your promote, even when both projects use the same
labels.

Only editors and admins of a project can promote that project's draft,
including from **Schema versions**. An organisation owner who is not one of them
is refused too. A rollback on
**Schema versions** asks you to type the version number and lists every class it
removes, whichever project put it there.
Editors and admins of the project can roll back, and so can an organisation
owner. A viewer's rollback is refused with `403` and the error code
`PROJECT_ROLE_REQUIRED`.

A compiled draft that has not been promoted is still offered after a reload,
and a draft promoted from **Schema versions** counts as the model's own promote, so
the next **Add without re-reading the others** works.

Nothing you declare affects a query until you do this. Compiling also writes
each model source's wrapper SQL over the source class's `nx:wrapperSql`.

### When a rebuild is refused

A refused rebuild, under **Integration Failed**, and a **Check** that says
**A rebuild would fail**, name what they are about by the names on your
screen: the dataset by its label and identifier, the class by its name, and
the alignment by its label. Under the sentence is a link to the fix:

| Refusal | Link |
| --- | --- |
| Two classes of one dataset, or two columns of one source class, under one integrated class or property; a label that would create an integrated class another alignment already created; any other refused alignment | **Open the alignment** opens the **Align** stage with that alignment marked **Opened from the error**, scrolled to and focused. The mark goes when a later rebuild or **Check** answers. |
| An edited wrapper reads columns its source no longer has | **Edit the wrapper** opens the dataset's **Wrapper** tab on that class. |
| A class has columns and no wrapper | **Open the dataset**, to bootstrap it again, and **Open the wrapper**. |
| A dataset has no schema yet | **Open the dataset**, which says why its bootstrap did not finish. |
| The model enrols a dataset of another project | **Open Enroll**, where the row can be removed from the model. That dataset is never named. |

The links only open pages, so a viewer sees them too. **Details** under a
named sentence opens the server's own sentence, which says what the named
one leaves out: the columns a stale wrapper's source has now, and every
dataset without a schema when there are several. A refusal that names
nothing, such as a full rebuild being required first, is shown in the
server's own words. An alignment named in the last error is also marked
**Named in the last compile error** in the accepted list.

Over the API, a failed compile job carries the same ids in `errorDetail`
beside `errorCode` and `errorMessage`, and `POST …/model/validate` carries
them in `detail`. The keys are `datasetId`, `classIri`, `otherClassIri`,
`propertyIri`, `otherPropertyIri`, `integratedClassIri`, `mappingId` (the
alignment's id) and `columns` (column names separated by commas). They are ids
only, never a label or a value, and `errorDetail` is absent when the failure
named nothing.

## Add a source to an already-promoted schema

Once a schema is promoted, you can add one more source without re-reading the
others. [Integrate incrementally](./integrate-incrementally.md) covers when to
choose that over a rebuild, the UI steps, the API call and the errors.

## Let Aran suggest alignments

The UI and the Python SDK ask the project route:

```http
POST /api/projects/{projectId}/model/suggest
{ "leftDatasetId": "…", "rightDatasetId": "…" }
```

The schema integration operator behind it is internal to Aran, so this is the
only way to ask.

These suggestions are based on property similarity. For join candidates based
on **data overlap** instead, see
[Run join discovery](./run-join-discovery.md), a different operator that
answers a different question.

## Troubleshooting

| Symptom | Cause |
| --- | --- |
| A dataset is missing from a picker | It is selected on the other side, which disables it. |
| A dataset is in the pickers but the rebuild skips it | It is not enrolled. Choosing it only shows its schema; enrol it in the **Enroll** stage (tick several and click **Enroll selected** to enrol them at once). |
| **Add Alignment** is disabled | Both elements are not selected yet, or the label is blank. An accepted alignment between the same two elements is refused with a message under the form. |
| The draft left an alignment out | The **Check** and the draft name the reason. Usually its two classes are not aligned into one integrated class yet. |
| *… are both classes of …* or *… are both columns of …* | The alignment would put two classes of one dataset under one integrated class, or two columns of one source class under one property. **Open the alignment** under the error takes you to it. See [Union two sources into one class](#union-two-sources-into-one-class). |
| The OQL class name is not my label | It was reached only through a join, so it is `Int_<sourceClass>`. |
| There is no **Promote v*N* (this project)…** button | No draft exists yet: the rebuild has not finished. |
| The join discovery panel stays open after **Accept & Add Alignments** | At least one candidate was refused. Each candidate is saved on its own, and the panel closes only when every one sent was added. The reason is on each refused row. A candidate refused for the request itself is refused again unchanged: change its label, or align it by hand. |
| A mapping exists but the query ignores it | Its status is not `ACCEPTED`. |

## Related

- [Integrate incrementally](./integrate-incrementally.md): add one source to a promoted schema.
- [The two wrapper fields](../how-it-works/wrapper-fields.md): what compiling overwrites.
- [OQL tutorial](../oql/tutorial.md): querying the result.
