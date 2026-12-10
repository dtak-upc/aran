package edu.upc.dtak.aran.core.domain.worksheet;

import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Collection;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * Persistence port for saved worksheets (V48). Tenant scoping is explicit in every call, and the
 * tabs document is stored as the domain wrote it.
 */
@NullMarked
public interface WorksheetRepository {

    /** Store a new worksheet. */
    Worksheet create(TenantContext tenant, Worksheet worksheet);

    Optional<Worksheet> findById(TenantContext tenant, UUID id);

    /**
     * The worksheets among {@code ids} that exist in this tenant, in one read — the products
     * listing names each product's origin, and one query per origin was a round trip each.
     */
    default List<Worksheet> findAllById(TenantContext tenant, Collection<UUID> ids) {
        return ids.stream().distinct().map(id -> findById(tenant, id)).flatMap(Optional::stream).toList();
    }

    /** A project's worksheets without their tabs, most recently saved first. */
    List<WorksheetSummary> findByProject(TenantContext tenant, UUID projectId);

    /**
     * Replace the stored worksheet with {@code saved} if, and only if, its stored version is still
     * {@code expectedVersion} — one atomic compare-and-set, so two saves that read the same version
     * cannot both land.
     *
     * @return whether it was replaced; false when the stored version moved on or the row is gone
     */
    boolean update(TenantContext tenant, Worksheet saved, long expectedVersion);

    /** Delete the worksheet; a product that recorded it keeps its OQL and loses the link (V48). */
    void delete(TenantContext tenant, UUID id);
}
