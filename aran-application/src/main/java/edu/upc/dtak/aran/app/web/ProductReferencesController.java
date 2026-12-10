package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.ProductReferenceDto;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.DataProductService;
import edu.upc.dtak.aran.core.service.ProductLineageService;
import edu.upc.dtak.aran.core.service.ProductLineageService.ProductReference;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.function.Function;
import java.util.stream.Collectors;
import org.jspecify.annotations.NullMarked;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * What every visible data product reads (UI Tier C1) — the reverse lookup behind "Used by" on a
 * dataset's and an integrated class's page (audit J2-F14: a dataset could not be deleted knowing
 * the product that read it; J4-F19: a class could not be merged knowing what depended on it).
 *
 * <p>One read for the workspace, on C7's precedent for sources: every product of every project the
 * caller is a member of, with the classes and datasets its OQL names — lowered against the ACTIVE
 * schema by {@code oql-references}, never optimized and never executed. A product whose OQL no
 * longer resolves is listed with {@code resolves: false} and the reason, never dropped: a product
 * that breaks is exactly what a reader of "Used by" needs to see.
 */
@Tag(name = "Data products")
@RestController
@RequestMapping("/api/products")
@NullMarked
public class ProductReferencesController {

    private final DataProductService products;
    private final ProductLineageService lineage;
    private final CurrentUserResolver currentUser;
    private final ProjectAccess projectAccess;

    public ProductReferencesController(DataProductService products, ProductLineageService lineage,
                                       CurrentUserResolver currentUser, ProjectAccess projectAccess) {
        this.products = products;
        this.lineage = lineage;
        this.currentUser = currentUser;
        this.projectAccess = projectAccess;
    }

    @Operation(operationId = "getProductReferences")
    @GetMapping("/references")
    public List<ProductReferenceDto> references() {
        AuthenticatedUser caller = currentUser.require();
        TenantContext tenant = caller.tenant();
        Set<UUID> visible = projectAccess.readableProjectIds(caller);
        List<DataProduct> mine = products.listAll(tenant).stream()
                .filter(p -> visible.contains(p.projectId()))
                .toList();
        Map<UUID, ProductReference> refs = lineage.references(tenant, mine).stream()
                .collect(Collectors.toMap(ProductReference::productId, Function.identity()));
        return mine.stream().map(p -> {
            ProductReference ref = refs.get(p.id());
            boolean known = ref != null;
            return new ProductReferenceDto(p.id(), p.projectId(), p.name(), p.accessMode(), p.status(),
                    known && ref.resolves(),
                    known ? ref.message() : "No schema is promoted, so nothing is read through one.",
                    known ? ref.classIris() : List.of(), known ? ref.datasetIds() : List.of());
        }).toList();
    }
}
