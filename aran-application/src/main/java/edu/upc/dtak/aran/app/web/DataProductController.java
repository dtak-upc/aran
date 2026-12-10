package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.responses.ApiResponse;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.web.dto.JobDtos.JobSubmission;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.CreateProductRequest;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.DataProductDto;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.KindUsageDto;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.OriginNames;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.ProductSourcesDto;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.ProductUsageDto;
import edu.upc.dtak.aran.app.web.dto.ProductDtos.ReaderDto;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.domain.ProductColumn;
import edu.upc.dtak.aran.core.domain.ProductTable;
import edu.upc.dtak.aran.core.domain.UsageEventRepository;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetTitles;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.DataProductService;
import edu.upc.dtak.aran.core.service.IdentityService;
import edu.upc.dtak.aran.core.service.ProductLineageService;
import edu.upc.dtak.aran.core.service.UsageService;
import edu.upc.dtak.aran.core.service.WorksheetService;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import jakarta.validation.Valid;
import java.util.Collection;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.http.HttpStatus;
import org.springframework.http.MediaType;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

/**
 * REST controller for a project's data products (M8, V18).
 *
 * <p>A data product is a named OQL view pinned to a schema version, materialized to
 * a parquet snapshot in the lake. Materialization runs on the job substrate
 * ({@code POST /{id}/materialize} → 202 + jobId); preview serves rows from the
 * materialized snapshot, never re-executing the query.
 *
 * <p>Every endpoint asks {@link ProjectAccess} first, and a by-id endpoint then requires the
 * product to be that project's (S2-1): the project gate alone would make any project the caller
 * can see a door to every product in the tenant by id.
 */
@Tag(name = "Data products")
@RestController
@RequestMapping("/api/projects/{projectId}/products")
public class DataProductController {

    /** How far back a product's page counts its reads, unless the caller asks otherwise. */
    static final int DEFAULT_USAGE_DAYS = 30;

    private final DataProductService productService;
    private final ProjectCaller projectCaller;
    private final WorksheetService worksheets;
    private final ProductLineageService lineage;
    private final UsageService usage;
    private final IdentityService identity;

    public DataProductController(DataProductService productService,
                                 ProjectCaller projectCaller,
                                 WorksheetService worksheets,
                                 ProductLineageService lineage,
                                 UsageService usage,
                                 IdentityService identity) {
        this.productService = productService;
        this.projectCaller = projectCaller;
        this.worksheets = worksheets;
        this.lineage = lineage;
        this.usage = usage;
        this.identity = identity;
    }

    @Operation(operationId = "listProducts")
    @GetMapping
    public List<DataProductDto> list(@PathVariable UUID projectId) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        TenantContext tenant = caller.tenant();
        Map<UUID, ProductTable> tables = servedTables(tenant, projectId);
        Map<UUID, String> cubes = productService.cubeMembership(tenant, projectId);
        List<DataProduct> rows = productService.list(tenant, projectId);
        Map<UUID, WorksheetTitles> origins = origins(caller, projectId, rows);
        Map<UUID, String> creators = creators(rows);
        return rows.stream().map(p -> toDto(p, tables, cubes, origins, creators)).toList();
    }

    /**
     * The datasets this product reads under the ACTIVE schema, each with how it is read and how old
     * its copy is (UI Tier C1, audit J6-F2) — planned, never executed. A product whose OQL no longer
     * plans answers {@code planned: false} with the reason, not an error: that is a fact about the
     * product its page shows. An engine that failed for another reason answers 500, which the page
     * shows as a failed read with Retry (review 2 of C1).
     */
    @Operation(operationId = "listProductSources")
    @GetMapping("/{productId}/sources")
    public ProductSourcesDto sources(@PathVariable UUID projectId, @PathVariable UUID productId) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        return ProductSourcesDto.from(lineage.sources(caller.tenant(), projectId, productId));
    }

    /**
     * Who read and built this product over the last {@code days} days, by kind and by person
     * (UI Tier C1, audit J6-F9) — from the metered rows (V49), aggregated server-side.
     */
    @Operation(operationId = "getProductUsage")
    @GetMapping("/{productId}/usage")
    public ProductUsageDto usage(@PathVariable UUID projectId, @PathVariable UUID productId,
                                 @RequestParam(defaultValue = "" + DEFAULT_USAGE_DAYS) int days) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        productService.get(caller.tenant(), projectId, productId);
        if (days < 1 || days > 366) {
            throw new IllegalArgumentException("days must be between 1 and 366");
        }
        UsageEventRepository.ProductUsage read = usage.productUsage(caller.tenantId(), productId, days);
        Map<UUID, String> names = identity.displayNames(read.readers().stream()
                .map(UsageEventRepository.ReaderUsage::userId).filter(Objects::nonNull).toList());
        return new ProductUsageDto(days,
                read.byKind().stream().map(k -> new KindUsageDto(k.kind(), k.events(), k.rows(), k.bytes(), k.lastAt()))
                        .toList(),
                read.readers().stream().map(r -> new ReaderDto(r.userId(),
                        r.userId() == null ? null : names.get(r.userId()), r.events(), r.lastAt())).toList());
    }

    @Operation(operationId = "createProduct")
    @ApiResponse(responseCode = "409", description = "NAME_TAKEN: the project already has a data product of that name.")
    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public DataProductDto create(@PathVariable UUID projectId,
                                 @Valid @RequestBody CreateProductRequest body) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        // A request body an existing client sent before this field existed carries no
        // accessMode at all (null, not a wire default) — MATERIALIZED is what that always meant.
        ProductAccessMode accessMode =
                body.accessMode() != null ? body.accessMode() : ProductAccessMode.MATERIALIZED;
        DataProduct created = productService.create(
                caller.tenant(), projectId, body.name(), body.description(),
                body.oql(), caller.userId(), accessMode, body.originWorksheetId(), body.originTabId());
        return toDto(created, servedTables(caller.tenant(), projectId), Map.of(), origins(caller, projectId, List.of(created)),
                creators(List.of(created)));
    }

    @Operation(operationId = "getProduct")
    @GetMapping("/{productId}")
    public DataProductDto get(@PathVariable UUID projectId, @PathVariable UUID productId) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        TenantContext tenant = caller.tenant();
        DataProduct product = productService.get(tenant, projectId, productId);
        return toDto(product, servedTables(tenant, projectId), productService.cubeMembership(tenant, projectId),
                origins(caller, projectId, List.of(product)), creators(List.of(product)));
    }

    @Operation(operationId = "materializeProduct")
    @ApiResponse(responseCode = "202", description = "The job started; follow it with GET /api/jobs/{jobId}.")
    @ApiResponse(responseCode = "400", description = "The product is VIRTUAL and has nothing to build.")
    @ApiResponse(responseCode = "402")
    @PostMapping("/{productId}/materialize")
    public ResponseEntity<JobSubmission> materialize(@PathVariable UUID projectId,
                                                     @PathVariable UUID productId) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        productService.get(caller.tenant(), projectId, productId);
        UUID jobId = productService.materialize(caller.tenant(), productId, caller.userId());
        return ResponseEntity.accepted().body(new JobSubmission(jobId));
    }

    /** The materialized snapshot's first rows, shaped like a workbench query result. */
    @Operation(operationId = "previewProduct")
    @ApiResponse(responseCode = "422")
    @GetMapping("/{productId}/preview")
    public ResponseEntity<String> preview(@PathVariable UUID projectId,
                                          @PathVariable UUID productId,
                                          @RequestParam(defaultValue = "100") int limit) {
        AuthenticatedUser caller = projectCaller.requireRead(projectId);
        productService.get(caller.tenant(), projectId, productId);
        // Metered for the caller (V49): the products page and an agent's read_product both read
        // here, and the product's page counts them among its readers.
        String payload = productService.preview(caller.tenant(), productId, limit, caller.userId());
        return ResponseEntity.ok().contentType(MediaType.APPLICATION_JSON).body(payload);
    }

    @Operation(operationId = "deleteProduct")
    @DeleteMapping("/{productId}")
    public ResponseEntity<Void> delete(@PathVariable UUID projectId, @PathVariable UUID productId) {
        AuthenticatedUser caller = projectCaller.requireWrite(projectId);
        productService.get(caller.tenant(), projectId, productId);
        productService.delete(caller.tenant(), productId);
        return ResponseEntity.noContent().build();
    }

    /**
     * The project's products as they are served, from {@link ProductCatalog} over that project —
     * the one derivation the JDBC tree, the query engine and the Iceberg catalog share, so the name
     * shown here is the name a statement over the project reads.
     */
    private Map<UUID, ProductTable> servedTables(TenantContext tenant, UUID projectId) {
        Map<UUID, ProductTable> tables = new HashMap<>();
        for (ProductTable table : productService.catalog(tenant, projectId).all()) {
            tables.put(table.product().id(), table);
        }
        return tables;
    }

    /**
     * The names of the worksheets these products came from (W-B10) — so "From worksheet X" names
     * it as it is called now — in one read, each tabs document parsed once however many products
     * share it. A worksheet that has gone since is simply absent.
     */
    private Map<UUID, WorksheetTitles> origins(AuthenticatedUser caller, UUID projectId,
                                               Collection<DataProduct> products) {
        Set<UUID> ids = products.stream().map(DataProduct::originWorksheetId).filter(Objects::nonNull)
                .collect(Collectors.toSet());
        return worksheets.titles(caller, projectId, ids);
    }

    private static OriginNames originNames(DataProduct product, Map<UUID, WorksheetTitles> origins) {
        WorksheetTitles w = product.originWorksheetId() == null ? null : origins.get(product.originWorksheetId());
        if (w == null) {
            return OriginNames.NONE;
        }
        String tabTitle = product.originTabId() == null ? null : w.tabTitles().get(product.originTabId());
        return new OriginNames(w.title(), tabTitle);
    }

    /** The creators' display names, one lookup per distinct creator (J6-F9). */
    private Map<UUID, String> creators(Collection<DataProduct> products) {
        return identity.displayNames(products.stream().map(DataProduct::createdBy).filter(Objects::nonNull).toList());
    }

    private static DataProductDto toDto(DataProduct product, Map<UUID, ProductTable> tables,
                                        Map<UUID, String> cubes, Map<UUID, WorksheetTitles> origins,
                                        Map<UUID, String> creators) {
        ProductTable table = tables.get(product.id());
        if (table == null) {
            // Not in the tenant listing it was read from (a concurrent write): its base name, and
            // doors judged off this row alone.
            table = new ProductTable(ProductCatalog.baseTableName(product.name()), product,
                    ProductColumn.fromJson(product.outputSchema()));
        }
        return DataProductDto.from(product, table, cubes.get(product.id()), originNames(product, origins),
                product.createdBy() == null ? null : creators.get(product.createdBy()));
    }
}
