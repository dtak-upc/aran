package edu.upc.dtak.aran.app.testsupport;

import edu.upc.dtak.aran.app.products.ProductRegistry;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import java.util.function.Supplier;
import org.jspecify.annotations.Nullable;

/**
 * A {@link ProductRegistry} whose caller reads the given projects — one, under {@link #HANDLE},
 * or none when {@code project} is null — and whose catalog is the supplied products of the asked
 * project and the caller's tenant, as the real registry filters them.
 */
public final class FixedProductRegistry implements ProductRegistry {

    /** The handle of the one project the single-project constructor reads. */
    public static final String HANDLE = "research";

    private final List<ReadableProject> readable;
    private final Supplier<List<DataProduct>> products;

    public FixedProductRegistry(@Nullable UUID project, Supplier<List<DataProduct>> products) {
        this(project == null ? List.of() : List.of(new ReadableProject(project, HANDLE)), products);
    }

    public FixedProductRegistry(List<ReadableProject> readable, Supplier<List<DataProduct>> products) {
        this.readable = readable.stream().sorted(Comparator.comparing(ReadableProject::handle)).toList();
        this.products = products;
    }

    @Override
    public List<ReadableProject> readableProjects(AuthenticatedUser caller) {
        return readable;
    }

    @Override
    public ProductCatalog catalogFor(AuthenticatedUser caller, UUID projectId) {
        return ProductCatalog.of(products.get().stream()
                .filter(p -> p.tenantId().equals(caller.tenantId()))
                .filter(p -> p.projectId().equals(projectId))
                .toList());
    }
}
