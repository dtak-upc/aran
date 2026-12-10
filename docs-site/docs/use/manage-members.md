---
title: 'Manage users, roles and project members'
sidebar_label: 'People and projects'
description: 'Create accounts and hand over the temporary password, choose between the two organisation roles, remove someone, and decide who sees each project and with which project role.'
# Diátaxis mode: how-to
---

An organisation's owners create and remove accounts from **Administration ›
Members**. Who sees a project, and what they may do in it, is decided
separately, in the project's **Members** section. This page covers both, and
what each role may do.

A person belongs to exactly one organisation. Aran refuses to add an account
that already belongs to another one, with *belongs to another organization.
An account can belong to one organization only.* Someone who needs to work in
two organisations needs two accounts.

## Organisation roles

Every member of an organisation has one of two roles.

| | Member | Owner |
| --- | --- | --- |
| Create projects | Yes | Yes |
| See a project | Only one they are a member of | Every project in the organisation |
| Promote, from **Schema versions**, a draft no project's integration run compiled | No | Yes |
| Roll back the active schema from **Schema versions** | Only to a version produced by a project where they are an editor or an admin | Yes |
| Read **Activity** | Lines of the projects they see | Every line in the organisation |
| Export **Activity** as CSV | No | Yes, when the licence includes it |
| Add, re-role or remove a project's members | Only as an admin of that project | Yes, for every project |
| Open **Administration** | No | Yes |
| Create, remove and reset accounts, change roles | No | Yes |
| Revoke another person's API token | No | Yes |

What someone may do inside a project is decided by their project role, below.

## Project roles

Every member of a project has one of three roles.

| | Viewer | Editor | Admin |
| --- | --- | --- | --- |
| See the project: its repositories, datasets, alignments, products, cubes, jobs and Activity lines | Yes | Yes | Yes |
| Run queries and save their own worksheets | Yes | Yes | Yes |
| Change what is in the project: register, refresh or delete repositories and datasets, edit alignments, compile, promote its draft, create or delete products and cubes, bootstrap or profile a dataset | No | Yes | Yes |
| Add, re-role and remove the project's members | No | No | Yes |

The person who creates a project is its first member and its admin. Someone
added without a role chosen is a viewer. Adding someone who is already a
member changes nothing, not even their role. A role is changed only with the
role list described in [Add someone to a project](#add-someone-to-a-project),
which over the API is `PATCH /api/projects/{id}/members/{userId}`.

### The owner rule

An organisation owner sees every project and manages the members of every
project, whether or not they are a member of it. Owning the organisation does
not by itself allow changing what is in a project. For that an owner needs
the editor or admin role in it, like anyone else; an owner can give themselves
that role, since they manage the project's members.

An owner who is not a member and tries a change is refused with *This needs
the editor role in the project. As an organization owner you can read it and
manage its members: add yourself as an editor first.*

### When a request is refused

| Answer | Meaning |
| --- | --- |
| 404, as if the project did not exist | You cannot see the project. The answer does not confirm that it exists. |
| 403 with the error code `PROJECT_ROLE_REQUIRED` | You can see the project, but the action needs a role you do not have. The message names the role, for example *This needs the editor role in the project. You are a viewer.* |
| 409 with the error code `LAST_PROJECT_ADMIN` | The change would leave the project without an admin. |

The server applies these rules whichever client sends the request, an API
token included: a token acts with its holder's project roles, so a viewer's
token can read the project and cannot change it, whatever its scope. The web
client hides the member controls from someone who cannot use them.

A project organises work, gates changes and holds a schema of its own. Its
members and the organisation's owners query that schema and read its data
products; someone outside the project, and not an owner, sees none of it.

### What the web client shows you

**Projects** has a **your role** column, and a project's panel a **Your role**
line: **Viewer**, **Editor**, **Admin**, or, for an owner outside the project,
**Not a member**. An owner sees every project of the organisation there. A
project chooser names a project you can only read with your standing after it:
*Clinical Trials (viewer)*, or *(not a member)* for an owner outside it.

Two projects may have the same name. The web client then shows each one's
handle beside the name wherever it names the project, as in *Sales · sales*
and *Sales · sales_2*. The form that creates a project says when a project
you can read already has the name, and creates the second one all the same. The handle is unique in the organisation, and it is the
name the project has over [JDBC](../tools/jdbc.md#one-catalog-per-project).

In a project you cannot change, every page still opens and every tab is still
there. What would change the project is disabled, and one sentence above it
says why:

- A viewer reads *You are a viewer of this project. Ask one of its admins for
  the editor role.*
- An organisation owner who is not an editor reads *Add yourself as an editor
  in Members to change this project.*, followed by **Open its members**, which
  opens the project's panel.

That covers registering, testing, editing and deleting repositories; adding,
uploading, refreshing, relabelling, profiling and deleting datasets; the
decisions in a schema drift review (applying, repairing or discarding a new
version); **Re-read source schema** in a dataset's source graph; retrying a
failed job; every stage of **Alignments** (enrolling, aligning,
reviewing, compiling, promoting, constraints and wrappers); building, refreshing
and deleting products and cubes; promoting a draft in **Schema versions**; and
**◈ save as data product** in the workbench. Pages that list several
projects' objects, such as **Repositories** and **Datasets**, disable only the
rows of the projects you cannot change.

What only reads stays yours: queries, exports, previews, **Check for schema
changes** and **Review changes** on a dataset (the review opens, and only its
decisions are disabled), a wrapper's **Validate & Preview**, the **Check** in the **Compile · Promote** stage, and your own saved
worksheets. A rollback in **Schema versions** is offered when the server says you may
make it, which includes an owner outside the project.

If the server refuses a change all the same, because your role changed since
the page opened, its sentence is shown where the action was, and the page reads
your roles again, so the controls you have lost are disabled from then on.

## Add someone to the organisation

1. Open the account menu (your name at the bottom of the navigation rail) and
   choose **Administration**. Only owners see this entry.
2. Under **Members**, fill in **Add someone**: the email, the full name and the
   role (**Member** or **Owner**; the form starts on **Member**).
3. Click **Create**.

Aran creates the account itself; there is no separate identity console to
open. A panel titled *Temporary password for &lt;name&gt;* then shows a
generated password. It is shown once. The panel stays until you click **I have
saved it**, so switching windows does not lose it.

- **Copy invitation** copies a short text with the sign-in address, the
  username (the email) and the temporary password.
- **Copy password** copies the password alone.

The new member is asked to choose their own password at their first sign-in.
If the temporary password is lost, reset it (below) to get a new one.

A new member sees no project until someone adds them to one. See
[Add someone to a project](#add-someone-to-a-project).

If the organisation's licence caps the number of users, a create past the cap
is refused. See [Licence configuration](../run/license-configuration.md).

### When the create is refused

| Message | Meaning |
| --- | --- |
| *… is already a member of this organization.* | They are already a member. If an earlier attempt timed out, it did add them: use **Reset password** to get a new temporary password. |
| *… belongs to another organization. An account can belong to one organization only.* | The account belongs to another organisation. |
| *An account for … already exists but has never signed in to Aran, so it cannot be added from here.* | Ask them to sign in once, then add them again. |
| *An Aran account for … already exists and was not removed from this organization, so it cannot be added from here.* | Ask your Aran administrator to move it. |

Adding again the email of someone you removed brings their account back. The
panel then reads *Access restored for &lt;name&gt; — temporary password*: they get
a new temporary password, and the password they had no longer works. Their
earlier API tokens stay revoked, and they see no project until you add them to
one.

## Change a role

Pick the new role in the person's **Role** column. Nothing changes until you
confirm the dialog, which says what the change does:

- **Make owner**: they see every project in the organisation and manage its
  members; they can add and remove members, change roles, reset passwords,
  revoke anyone's API tokens and open Administration.
- **Make member**: they lose access to Administration immediately and keep
  their projects and API tokens.

The only owner cannot be made a member; make someone else an owner first. You
can give up your own owner role (**Make me a member**). You then leave
Administration at once, and only another owner can make you an owner again.

## Reset a password

Click the key icon on the person's row and confirm **Reset password**. Their
current password stops working immediately, the same one-time panel shows a new
temporary password, and their API tokens keep working.

You cannot reset your own password here. Use **Change password** in your
account menu.

## Remove someone

Click the bin icon on the person's row. The confirmation says what the removal
does:

- They lose access immediately and cannot sign in.
- Every API token they hold is revoked, so scripts and notebooks that use one
  stop working.
- They are removed from every project. A project only they administer is
  given to you as its admin, so every project keeps someone who manages its
  members. Nothing in any project is deleted.

After the removal a panel names how many tokens were revoked and which
projects, if any, you now administer. You cannot remove yourself; another
owner has to.

## Add someone to a project

Only a project's members and the organisation's owners see the project, its
repositories and its datasets, and only its editors and admins can change
them. The person who creates a project is its first member and its admin.
Membership is a read boundary too: a project's schema, the results of queries
over it and its data products can be read only by its members and the
organisation's owners, in the browser and over JDBC, Iceberg, the Python
client and MCP.

1. Open **Projects** and click the project's name. Its panel opens.
2. In the **Members** section, pick a person in **Add someone…**, pick their
   role (the list starts on **Viewer**) and click **Add**. The list offers
   everyone in the organisation who is not a member yet.

To change someone's role, pick the new one in the list beside their name. The
change takes effect at once, and a line under the list says what it is now.
Two changes ask first: making someone else an admin (**Make admin**) and
lowering your own role (**Make me a viewer** or **Make me an editor**).

To take someone out, click the remove icon beside their name and confirm
**Remove from project**. They stop seeing the project, its repositories and
its datasets, and can no longer change them. An organisation owner removed this
way still sees the project and manages its members, but can no longer change
what is in it. Its datasets, alignments and
products are kept.

A project always keeps an admin. Its last admin can be neither removed nor
given another role: make someone else an admin first. A line under the list
says so while there is only one.

Only the project's admins and the organisation's owners see the add, role and
remove controls. Everyone else who sees the project sees the list with each
member's role.

The project role matters beyond the project's own pages: only an editor or an
admin of a project can promote that project's draft schema or roll the
schema back to a version it produced. See
[Manage schema versions](./manage-schema-versions.md).

## Every change is recorded

Creating, removing and reinstating a member, a role change, a password reset,
an API token revoked, and a project member added, given another role or
removed each write a line to **Activity**. Lines about people, roles and API tokens are visible to
owners only. See [Find your way around](../start-here/find-your-way-around.md#activity).

## The other Administration sections

| Section | What it shows |
| --- | --- |
| **Usage** | What each member has consumed, sorted by activity. |
| **Storage** | What the organisation holds in storage, read live. |
| **Credentials** | Every API token in the organisation, with a revoke action. |
| **Activity** | The organisation's audit lines, the same feed as the workspace **Activity** page. |
| **License** | What the licence permits and how close the organisation is to each limit. See [Licence configuration](../run/license-configuration.md). |
| **System** | This deployment's version and the state of the services it depends on. |

## Related

- [Connect your tools](../tools/index.md): API tokens and their scopes.
- [Multi-tenancy](../how-it-works/multi-tenancy.md): how organisations are kept apart.
