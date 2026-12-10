---
title: 'Multi-tenancy and the tenant context'
sidebar_label: 'Multi-tenancy'
description: 'How the active tenant is resolved from the caller''s membership row, propagated through the request, and enforced in the persistence layer.'
# Diátaxis mode: explanation
---

Aran is multi-tenant on a shared schema with a discriminator column. Every
tenant-owned row carries a tenant id, and Aran filters queries by it. This page
covers how the id reaches the persistence layer and where the filtering is
enforced.

## Where the tenant comes from

From Aran's own `membership` row, and never from a header, a query parameter,
a body field or a token claim. A caller could set any of the first three to
someone else's tenant, and a claim would be a second record that nothing keeps
in agreement with the membership table. Aran's own database is the single
answer.

`TenantResolutionFilter` runs after Spring Security's authentication filters,
which is what its very late `@Order` is for. By then the caller is already
authenticated through one of two paths:

- A JWT session. The filter asks `CurrentUserResolver` for the caller's
  identity, then `IdentityService.soleMembership(userId)` for their one
  membership row.
- An API token. `ApiTokenAuthentication` already carries the token
  owner's tenant id, resolved when the token itself was looked up.

Both paths bind through the same `TenantContextHolder.runWith` call, so a
token-authenticated request (the JDBC endpoint, the Python SDK) is bound
exactly like a browser request.

A request with no resolvable tenant, such as the public `GET /api/health` or
an authenticated caller with no membership, passes through with nothing bound and
does not get a default tenant. If it reaches tenant-scoped code,
`TenantContextHolder.require()` throws, and that loud failure is intended.

There is no tenant switcher, because a user holds at most one membership.
`uq_membership_user` (V23) enforces that in the database, and `soleMembership`
refuses to guess if it finds more than one. A person who needs two tenants
holds two Aran users, as one person can hold two Google accounts. This is also
why the browser end-to-end suite runs one Keycloak user per spec.

## Why `ScopedValue` and not `ThreadLocal`

`TenantContextHolder` uses `ScopedValue`, standard as of Java 25, instead of
`ThreadLocal`, for three reasons:

- Immutability within the scope. Nothing can reassign a scoped value for
  the duration of a bound scope, so a downstream call cannot silently change
  the caller's tenant.
- Safe inheritance across forks. Structured-concurrency forks inherit the
  binding cheaply, without the leak risk `ThreadLocal` carries on pooled
  platform threads. Request handling runs on virtual threads, so that risk
  applies here.
- No teardown to forget. With the `where(...).run(...)` shape the binding ends
  when the block ends, and there is no `clear()` for a code path to skip.

```java
TenantContextHolder.runWith(tenant, () -> {
    // everything called transitively from here sees this tenant
});
// binding is gone

// The value-returning twin, used by the operator orchestrator:
var result = TenantContextHolder.callWith(tenant, () -> orchestrate(request));
```

As a result, services do not take a tenant argument or thread one through
their call chains. Operators are the exception: an `OperatorRequest` carries
`tenantId` explicitly, because operators run from job threads as well as
request threads and should not depend on ambient state.

## Where enforcement actually happens

In each query, and only there. The rule the persistence adapters follow is
that a query against a tenant-owned table names the tenant in its own
predicate, list queries and by-id reads and deletes alike, and that predicate
is the boundary.
A project's member rows carry no tenant column, so their queries reach the
tenant through the project's. The exceptions are the lookups that find the
tenant in the first place (a user's memberships, an API token by its hash) and
rows reached through an id the caller has already resolved within its tenant: a
membership removed by its id; an API token stamped with its last use after the
lookup that authenticated it.

Nothing behind the predicate narrows a query that forgets it. There is
deliberately no Hibernate `@Filter` on tenant-owned entities: Hibernate
consults a filter only when it plans a query, never for a load by primary key
or for native SQL, and a partial net mistaken for the boundary is worse than
none. A new repository method carries its own tenant predicate, whether it
lists rows or loads one by id.

The build enforces that. A test enumerates every repository in the persistence
adapter and fails on a derived or hand-written query that does not name the
tenant, on a call to an inherited by-id or whole-table method (`findById`,
`findAll`, `count`, `deleteById` and the like) of a tenant-owned repository, and
on a new place that writes its own JPQL or SQL or loads a row by id, whether
through JPA's `EntityManager`, a Hibernate session or JDBC. Each deliberate
exception, such as the authentication lookups, the startup sweeps and the
refresh scheduler, is listed in the test with its reason.

One runtime check sits beside the predicates, as a tripwire for a wrong value
and not as the boundary. While a tenant is bound, `TenantMismatchTripwire`
refuses, with a `SecurityException`, to let Hibernate insert or update a
tenant-owned row that belongs to a different tenant: a row built for one tenant
and saved while another is bound fails instead of being written. It checks a
read only for a row keyed by its tenant id, which today is the licence: Hibernate
calls it before it fills in the rest of a loaded row, so for every other table
the tenant is not known yet when it runs. With nothing bound (at startup, in the
refresh scheduler) it does nothing.

Database row-level security, with Postgres policies keyed on the transaction's
tenant, is planned for the hosted multi-tenant offering. It is not part of this
release.

The JDBC endpoint applies the same discipline outside JPA. A statement handle
is a guessable integer, so a `fetch` re-verifies that the tenant fetching a
statement is the tenant that opened it and does not trust the handle.

```mermaid
flowchart TB
  accTitle: How the tenant is resolved and enforced
  accDescr: A bearer JWT or an API token is validated by Spring Security, then TenantResolutionFilter resolves the tenant from Aran's own membership row — via IdentityService.soleMembership for a JWT caller, or directly from the token's owner for an API token — and binds it as a ScopedValue. Repository queries and loads by primary key against tenant-owned tables name that tenant in their own predicate, which is the boundary. TenantMismatchTripwire compares the binding with the tenant of each tenant-owned row Hibernate inserts or updates, and of a licence row it loads, and refuses a mismatch, as a tripwire rather than the boundary.
  JWT["Bearer JWT"]
  TOK["API token"]
  SEC["Spring Security<br/><i>validates signature / token</i>"]
  TRF["TenantResolutionFilter<br/><i>resolves via membership row</i>"]
  SV["ScopedValue binding"]
  Q["Queries and loads by primary key<br/><i>explicit tenant predicate in the repository</i>"]
  TW["TenantMismatchTripwire<br/><i>refuses an insert or update, or a licence read,<br/>under another bound tenant</i>"]

  JWT --> SEC --> TRF --> SV --> Q
  TOK --> SEC
  SV --> TW

  classDef ok fill:#7c3aed,stroke:#5b21b6,color:#ffffff
  classDef warn fill:#e8b339,stroke:#a56e1a,color:#15151b
  class JWT,TOK,SEC,TRF,SV,Q ok
  class TW warn
```

## What is isolated

| Resource | Isolation |
| --- | --- |
| Platform tables (projects, repositories, datasets, jobs, licences) | Tenant discriminator column and an explicit tenant predicate in each query, which a build-time test requires; a tripwire refuses an insert or update, or a licence read, under another bound tenant |
| Schema graph | One Fuseki dataset per tenant UUID; each project's active graph is `urn:aran:schema:project:<projectId>` inside it |
| Lake snapshots | Addressed by dataset, which is itself tenant-owned |
| Operator invocations | `OperatorRequest.tenantId`, passed explicitly |

## Related

- [Architecture](./architecture.mdx): where tenant resolution sits in the request path.
- [Core concepts](../start-here/core-concepts.md): tenants, projects and users.
