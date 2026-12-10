package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.service.ProductLineageService.ProductReference;
import edu.upc.dtak.aran.core.service.SchemaDiffService.ChangedClass;
import edu.upc.dtak.aran.core.service.SchemaDiffService.SchemaDiff;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.stereotype.Service;

/**
 * What a promote of one version would take with it, for the version's own project — the only one
 * a promote reaches: the products that stop working or read a class it changes, the materialized
 * products that turn stale, and the enforced rules on a class it removes. It reads and never writes.
 *
 * <p>Which classes a product reads is asked of the ACTIVE schema ({@code oql-references}), because
 * the engine plans against no other version. That is exact for a removed class — a query that names
 * it cannot plan once it is gone, which is what the promote's own re-check of virtual products then
 * finds — and only a warning for a changed one: a reference names classes, not properties, so
 * "reads a class this changes" is all that can be said without guessing.
 */
@Service
@NullMarked
public class PromoteImpactService {

    private final GraphVersionPort versions;
    private final SchemaDiffService diffs;
    private final DataProductRepository products;
    private final ProductLineageService lineage;
    private final IntegrationModelRepository models;
    private final IntegrationModelService modelService;

    public PromoteImpactService(GraphVersionPort versions, SchemaDiffService diffs, DataProductRepository products,
                                ProductLineageService lineage, IntegrationModelRepository models,
                                IntegrationModelService modelService) {
        this.versions = versions;
        this.diffs = diffs;
        this.products = products;
        this.lineage = lineage;
        this.models = models;
        this.modelService = modelService;
    }

    /** The worst a promote does to a product's query; a product only going stale has none. */
    public enum Effect {
        /** A VIRTUAL product reads a class the version removes: every read fails from the promote on. */
        STOPS_WORKING,
        /** A MATERIALIZED product reads a class the version removes: its snapshot serves, its next build fails. */
        REFRESH_FAILS,
        /** The product reads a class the version changes; whether its query still plans is not known. */
        READS_CHANGED_CLASS
    }

    /** {@code classIris}: the classes behind {@code effect}, the removed or the changed ones it reads. */
    public record AffectedProduct(UUID id, String name, ProductAccessMode accessMode, @Nullable Effect effect,
                                  boolean turnsStale, List<String> classIris) {}

    public record AffectedRule(UUID id, String classIri, String expression) {}

    /**
     * {@code canPromote} and {@code promoteRefusal} are the promote's own answer
     * ({@link IntegrationModelService#promoteRefusal}), the caller's role aside.
     */
    public record PromoteImpact(UUID versionId, int versionNumber, @Nullable Integer activeVersionNumber,
                                boolean canPromote, @Nullable String promoteRefusal,
                                List<AffectedProduct> products, List<AffectedRule> rules) {

        /** The same impact, refused for the caller (the role the promote route checks first). */
        public PromoteImpact refusedFor(String refusal) {
            return new PromoteImpact(versionId, versionNumber, activeVersionNumber, false, refusal, products, rules);
        }
    }

    public PromoteImpact impact(TenantContext tenant, GraphVersion version) {
        UUID projectId = version.projectId();
        Optional<ConflictException> refusal = modelService.promoteRefusal(tenant, version);
        GraphVersion active = versions.findCurrentActive(tenant, projectId).orElse(null);
        Set<String> removed = new HashSet<>();
        Set<String> changed = new HashSet<>();
        if (active != null && !active.id().equals(version.id())) {
            SchemaDiff diff = diffs.diff(tenant, active.id(), version.id());
            removed.addAll(diff.removedClasses());
            diff.changedClasses().stream().map(ChangedClass::classIri).forEach(changed::add);
        }

        List<DataProduct> ofProject = products.findByProject(tenant, projectId);
        Map<UUID, List<String>> reads = new HashMap<>();
        // One engine call, and none when the version removes and changes nothing (the usual
        // incremental add), since then no product's reading can be touched.
        if (!ofProject.isEmpty() && !(removed.isEmpty() && changed.isEmpty())) {
            for (ProductReference ref : lineage.references(tenant, ofProject)) {
                if (ref.resolves()) {
                    reads.put(ref.productId(), ref.classIris());
                }
            }
        }

        List<AffectedProduct> affected = new ArrayList<>();
        for (DataProduct product : ofProject) {
            List<String> classes = reads.getOrDefault(product.id(), List.of());
            List<String> hitRemoved = classes.stream().filter(removed::contains).toList();
            List<String> hitChanged = classes.stream().filter(changed::contains).toList();
            Effect effect = !hitRemoved.isEmpty()
                    ? (product.accessMode() == ProductAccessMode.VIRTUAL ? Effect.STOPS_WORKING : Effect.REFRESH_FAILS)
                    : !hitChanged.isEmpty() ? Effect.READS_CHANGED_CLASS : null;
            boolean turnsStale = DataProductService.turnsStaleWhenActive(product, version.id());
            if (effect != null || turnsStale) {
                affected.add(new AffectedProduct(product.id(), product.name(), product.accessMode(), effect, turnsStale,
                        effect == null ? List.of() : hitRemoved.isEmpty() ? hitChanged : hitRemoved));
            }
        }

        List<AffectedRule> rules = removed.isEmpty() ? List.of()
                : models.findEnforcedConstraints(tenant, projectId).stream()
                        .filter(c -> c.enforced() && removed.contains(c.classIri()))
                        .map(c -> new AffectedRule(c.id(), c.classIri(), c.expression()))
                        .toList();

        return new PromoteImpact(version.id(), version.versionNumber(),
                active == null ? null : active.versionNumber(),
                refusal.isEmpty(), refusal.map(Throwable::getMessage).orElse(null), affected, rules);
    }
}
