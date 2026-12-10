package edu.upc.dtak.aran.app.products;

import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.domain.ProjectHandles;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.DataProductService;
import edu.upc.dtak.aran.core.service.ProjectService;
import java.util.Comparator;
import java.util.List;
import java.util.UUID;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;

/** Wiring for {@link ProductRegistry}, outside both surfaces that read it. */
@Configuration
public class ProductRegistryConfiguration {

    /**
     * A project's data products, named as SQL tables, and the projects a caller may open.
     *
     * <p>{@code ProductCatalog} does the naming and is shared with the query engine, which
     * registers the DuckDB views a client's SQL then reads. One derivation, two readers — a second
     * copy would offer a name in the tree that nothing could execute. The handles come from
     * {@link ProjectService#handles}, over every project of the organization, for the same reason.
     */
    @Bean
    ProductRegistry productRegistry(DataProductService products, ProjectService projects) {
        return new ProductRegistry() {
            @Override
            public List<ReadableProject> readableProjects(AuthenticatedUser caller) {
                ProjectHandles handles = projects.handles(caller);
                return projects.readableProjectIds(caller).stream()
                        .map(id -> new ReadableProject(id, handles.handleOf(id)))
                        .sorted(Comparator.comparing(ReadableProject::handle))
                        .toList();
            }

            @Override
            public ProductCatalog catalogFor(AuthenticatedUser caller, UUID projectId) {
                return products.catalog(caller.tenant(), projectId);
            }
        };
    }
}
