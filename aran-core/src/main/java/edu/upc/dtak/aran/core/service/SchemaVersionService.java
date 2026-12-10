package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.jspecify.annotations.NullMarked;
import org.springframework.stereotype.Service;

/**
 * Read + lifecycle operations over a project's schema {@link GraphVersion} history:
 * listing every version and rolling a {@code HISTORICAL} one back to active. Each project has its
 * own history and its own live schema; a rollback acts on the project of the version it is given.
 *
 * <p>Promotion (DRAFT → ACTIVE) already lives on {@link GraphStore}; this service adds the
 * two capabilities the versions view needs on top of it without mutating status in place.
 */
@Service
@NullMarked
public class SchemaVersionService {

    private final GraphVersionPort versionPort;
    private final GraphStore graphStore;
    private final DataProductService dataProductService;
    private final SchemaVersionLock versionLock;

    public SchemaVersionService(GraphVersionPort versionPort, GraphStore graphStore,
                                DataProductService dataProductService, SchemaVersionLock versionLock) {
        this.versionPort = versionPort;
        this.graphStore = graphStore;
        this.dataProductService = dataProductService;
        this.versionLock = versionLock;
    }

    /** Every version of the project, newest version number first. */
    public List<GraphVersion> list(TenantContext tenant, UUID projectId) {
        return versionPort.findAll(tenant, projectId);
    }

    /**
     * The version, whichever project it belongs to; the caller checks that project's access.
     *
     * @throws ResourceNotFoundException when the organization has no such version
     */
    public GraphVersion find(TenantContext tenant, UUID versionId) {
        return versionPort.findById(tenant, versionId)
                .orElseThrow(() -> new ResourceNotFoundException("Schema version not found: " + versionId));
    }

    /**
     * Roll a {@code HISTORICAL} version back to active. Never mutates a status field in
     * place: it re-materialises that version's full graph as a fresh DRAFT and promotes it,
     * so the returned ACTIVE version is a <em>new</em> version number carrying the old shape.
     *
     * @throws ResourceNotFoundException when the version does not exist (or is not visible)
     * @throws IllegalArgumentException  when the version is not {@code HISTORICAL}
     */
    public GraphVersion rollback(TenantContext tenant, UUID versionId, AuditedActor actor) {
        // The lock a promote takes: a rollback is a new draft and its promote, and a promote that
        // landed between the two would be replaced by a schema the person rolling back never saw.
        return versionLock.call(tenant, () -> rollbackLocked(tenant, versionId, actor));
    }

    private GraphVersion rollbackLocked(TenantContext tenant, UUID versionId, AuditedActor actor) {
        GraphVersion target = versionPort.findById(tenant, versionId)
                .orElseThrow(() -> new ResourceNotFoundException("Schema version not found: " + versionId));
        if (!"HISTORICAL".equals(target.status())) {
            throw new IllegalArgumentException(
                    "Only HISTORICAL versions can be rolled back; version " + target.versionNumber()
                            + " is " + target.status());
        }

        Model snapshot = graphStore.readVersion(tenant, versionId);

        UUID projectId = target.projectId();
        GraphVersion fresh = graphStore.replaceDraft(tenant, projectId, snapshot, actor);
        // The new version carries the old shape under a new number; the note is what says so in
        // the history, which otherwise cannot tell a rollback from a rebuild.
        GraphVersion draft = versionPort.save(tenant, new GraphVersion(fresh.id(), fresh.tenantId(),
                projectId, fresh.versionNumber(), fresh.status(), fresh.createdAt(), fresh.createdBy(),
                fresh.promotedAt(), "Rollback to version " + target.versionNumber()));
        GraphVersion promoted = graphStore.promote(tenant, projectId, draft.id(), actor);
        // A new ACTIVE version exists — the project's READY data products pinned elsewhere go
        // STALE (M8). Another project's products read another live schema and stay as they are.
        dataProductService.markStaleForVersionChange(tenant, projectId);
        return promoted;
    }
}
