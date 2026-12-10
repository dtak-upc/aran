/**
 * Outbound persistence adapter for Aran.
 *
 * <p>This module implements the persistence-facing SPI ports declared by
 * {@code aran-core}, backed by Spring Data JPA / Hibernate 7. It is wired into
 * the application via {@code runtimeOnly}, so the core depends on the port
 * interfaces but never on this concrete implementation — the adapter is
 * swappable.
 *
 * <p><strong>Multi-tenancy responsibility.</strong> Tenants share one schema, and
 * every tenant-owned row carries a {@code tenant_id} discriminator. The boundary is
 * the {@code tenant_id} predicate a query against a tenant-owned table writes for
 * itself, by-id reads and deletes included; {@code project_member}, which has no
 * tenant column, reaches it through its project's. The exceptions are the lookups
 * that find the tenant in the first place (a user's memberships, an API token by its
 * hash) and rows reached through an id the caller already resolved in its tenant: a
 * membership deleted by its id, a token touched after the lookup that authenticated
 * it. Nothing behind the predicate narrows a query that forgets it: the
 * session-level tenant filter this adapter once had applied only to queries inside a
 * transaction, never to a load by primary key or to native SQL, so it looked like a
 * guarantee and was not one.
 * {@code TenantScopedFinderTest} is what keeps every query honest: it fails the build
 * on a repository query or an inherited by-id or whole-table call that does not name
 * the tenant, and on a new class that queries past a repository — through the
 * {@code EntityManager}, a Hibernate session or JDBC — unless the test lists it with a
 * reason.
 */
package edu.upc.dtak.aran.adapter.persistence;
