package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * Port interface for managing graph versioning metadata in Postgres.
 *
 * <p>Every read of "the live schema" names its project: each project has its own ACTIVE version
 * and its own numbering, and an answer for the whole organization would mix them. A by-id read
 * stays per tenant; its caller compares the row's project with the project it was asked about.
 */
@NullMarked
public interface GraphVersionPort {
    GraphVersion save(TenantContext tenant, GraphVersion version);
    Optional<GraphVersion> findById(TenantContext tenant, UUID id);
    Optional<GraphVersion> findCurrentActive(TenantContext tenant, UUID projectId);
    Optional<GraphVersion> findLatest(TenantContext tenant, UUID projectId);

    /** All versions of the project, newest version number first (M7 versions view). */
    List<GraphVersion> findAll(TenantContext tenant, UUID projectId);

    /**
     * Make {@code versionId} the project's ACTIVE version, stamped {@code promotedAt}, and the
     * current ACTIVE one (if another) HISTORICAL — both rows in one transaction, demotion first.
     * Two separate saves could leave no ACTIVE row, or the old one still ACTIVE beside a graph
     * that had already moved, whenever the second failed.
     *
     * @return the version as now stored
     * @throws IllegalArgumentException when the version is not one of the project's
     */
    GraphVersion activate(TenantContext tenant, UUID projectId, UUID versionId, Instant promotedAt);
}
