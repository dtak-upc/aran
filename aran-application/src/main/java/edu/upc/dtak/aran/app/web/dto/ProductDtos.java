package edu.upc.dtak.aran.app.web.dto;

import edu.upc.dtak.aran.core.domain.BuildProvenance;
import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.domain.ProductColumn;
import edu.upc.dtak.aran.core.domain.ProductTable;
import edu.upc.dtak.aran.core.service.ProductLineageService;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Data-transfer objects for the data products API (M8). A {@link DataProductDto} is a
 * {@code data_product} row plus what is derived when it is read: the table name, Iceberg door and
 * columns the tenant's {@code ProductCatalog} serves it under, the cube it belongs to, its origin
 * worksheet's and tab's current titles, its creator's name and its parsed build provenance.
 */
public final class ProductDtos {

    private ProductDtos() {
    }

    /**
     * Body of {@code POST /api/projects/{projectId}/products}.
     *
     * @param accessMode MATERIALIZED or VIRTUAL (Phase 5); {@code null} — the field an existing
     *                   client's request body simply does not have — defaults to MATERIALIZED
     *                   at the controller, exactly today's only behavior.
     * @param originWorksheetId the saved worksheet the query came from (W-B10); null when it came
     *                   from an unsaved one, or from anywhere but the workbench
     * @param originTabId the tab of that worksheet, when it is in the worksheet as last saved
     */
    public record CreateProductRequest(
            @NotBlank @Size(max = 120, message = "product name must be at most 120 characters") String name,
             @Nullable String description,
                                       @NotBlank String oql,
                                       @Nullable ProductAccessMode accessMode,
                                       @Nullable UUID originWorksheetId, @Nullable String originTabId) {}

    /**
     * Where a product came from, as the products screen says it (W-B10): the worksheet's and the
     * tab's names, read now — a rename of either shows. Both null when the worksheet is gone (the
     * product then still has its {@code originTabId}: "from a worksheet since deleted").
     */
    public record OriginNames(@Nullable String worksheetTitle, @Nullable String tabTitle) {
        public static final OriginNames NONE = new OriginNames(null, null);
    }

    /**
     * {@code GET …/products/{id}/sources} (UI Tier C1, J6-F2): the datasets the product's plan reads
     * against the ACTIVE schema, each with how it is read and how old its copy is.
     *
     * @param schemaVersion the ACTIVE schema version a {@code PINNED} leaf's copy is pinned at, and
     * @param promotedAt    when it was promoted (a pinned copy was taken before then); both null
     *                      when no leaf serves a pin
     */
    public record ProductSourcesDto(boolean planned, @Nullable String reason, List<SourceLeafDto> leaves,
                                    @Nullable Integer schemaVersion, @Nullable Instant promotedAt) {
        public static ProductSourcesDto from(ProductLineageService.ProductSources s) {
            return new ProductSourcesDto(s.planned(), s.reason(), s.leaves().stream().map(SourceLeafDto::from).toList(),
                    s.schemaVersion(), s.promotedAt());
        }
    }

    /**
     * One dataset a product reads.
     *
     * @param access   {@code SNAPSHOT}, {@code LIVE} or {@code LIVE_WITH_COPY} (the dataset API's
     *                 {@code accessMode}); null when the dataset's row is gone
     * @param copyAt   when the copy {@code copyServes} names was taken; null with no copy, a copy
     *                 older than the record, or a pinned copy that is no longer the row's
     * @param copyHow  {@code REFRESHED} or {@code ATTACHED} — which of the two {@code copyAt} is
     * @param copyMayServe for {@code LIVE_WITH_COPY}: whether the planner may serve the copy now
     *                 (an interval refresh keeping it within its bound); false means every read is
     *                 live; null for any other access
     * @param copyNotServedBecause when {@code copyMayServe} is false, why: {@code PLACEMENT_OFF},
     *                 {@code NO_SCHEDULE}, {@code NEVER_REFRESHED} or {@code STALE}; null otherwise
     * @param copyServes which artifact {@code copyAt} is the age of: {@code PINNED} (the copy the
     *                 ACTIVE schema graph pinned at the last promote, which is what a snapshot-
     *                 served read uses), {@code ROW} (the dataset row's own copy, which a dual-access
     *                 leaf's placement gate measures) or null (nothing is read from a copy)
     * @param newerCopyAt for a {@code PINNED} leaf whose row has since taken a newer copy, when that
     *                 one was taken; no read serves it until the next promote. Null otherwise
     */
    public record SourceLeafDto(String datasetId, @Nullable String datasetName, @Nullable UUID repositoryId,
                                @Nullable String repositoryName, @Nullable UUID projectId,
                                @Nullable DatasetAccessMode access, @Nullable Instant copyAt,
                                @Nullable String copyHow, @Nullable Long refreshEverySeconds,
                                @Nullable Boolean copyMayServe, @Nullable String copyNotServedBecause,
                                @Nullable String copyServes, @Nullable Instant newerCopyAt) {
        static SourceLeafDto from(ProductLineageService.Leaf l) {
            return new SourceLeafDto(l.datasetId(), l.datasetName(), l.repositoryId(), l.repositoryName(),
                    l.projectId(), l.access(), l.copyAt(), l.copyHow(), l.refreshEverySeconds(),
                    l.copyMayServe(), l.copyNotServedBecause(), l.copyServes(), l.newerCopyAt());
        }
    }

    /**
     * {@code GET /api/products/references} (UI Tier C1): every product of the projects the caller
     * can see, with the classes and datasets its OQL names — the reverse lookup behind a dataset's
     * and a class's "Used by".
     *
     * @param resolves false when the product's OQL no longer resolves against the ACTIVE schema;
     *                 {@code message} says why and the lists are empty
     */
    public record ProductReferenceDto(UUID productId, UUID projectId, String name, ProductAccessMode accessMode,
                                      DataProductStatus status, boolean resolves, @Nullable String message,
                                      List<String> classIris, List<String> datasetIds) {}

    /**
     * {@code GET …/products/{id}/usage} (UI Tier C1, J6-F9): the product's metered reads and builds
     * over the last {@code days} days, by kind and by person.
     */
    public record ProductUsageDto(int days, List<KindUsageDto> byKind, List<ReaderDto> readers) {}

    public record KindUsageDto(String kind, long events, long rows, long bytes, @Nullable Instant lastAt) {}

    /** @param name the person's display name now; null for work no person asked for */
    public record ReaderDto(@Nullable UUID userId, @Nullable String name, long events, @Nullable Instant lastAt) {}

    /**
     * A data product as the API renders it.
     *
     * @param schemaVersionId       the version the product was defined against (never moves)
     * @param builtAgainstVersionId the version its last successful build ran under (UI-OD12) —
     *                              what a MATERIALIZED product's rows mean; null when never built,
     *                              VIRTUAL, or built before V47 recorded it
     * @param tableName             the table it is served as in the JDBC {@code products} schema
     *                              (and the Iceberg {@code products} namespace), from
     *                              {@code ProductCatalog} over the whole tenant — normalised and
     *                              possibly suffixed, which the name alone does not tell a reader
     * @param servedOverIceberg     whether the read-only Iceberg catalog serves it
     *                              ({@code ProductTable.servedOverIceberg}, the rule the catalog itself
     *                              filters on): false for VIRTUAL, never-built, and a product built
     *                              before V29 recorded its columns
     * @param memberOfCube          the cube whose star this product belongs to, or null; such a
     *                              product is deleted with its cube, never on its own
     * @param originWorksheetId     the saved worksheet it was created from (W-B10) — written once at
     *                              creation, set to null by the database when that worksheet is
     *                              deleted; never updated otherwise (no update path, D12)
     * @param originTabId           the tab of that worksheet; it outlives a deleted worksheet
     * @param originWorksheetTitle  the worksheet's name now, or null when it is gone
     * @param originTabTitle        the tab's name now, or null when it is gone
     * @param columns               the product's columns as recorded ({@code output_schema}, V29) —
     *                              at its last build for a MATERIALIZED product, at definition for a
     *                              VIRTUAL one; empty when none were recorded (UI Tier C1, J6-F9)
     * @param createdByName         its creator's display name now, or null when the creator is
     *                              unknown or no longer a user (UI Tier C1, J6-F9)
     * @param build                 what its last successful build read (UI Tier D6, J6-F16): each
     *                              dataset live or from which lake copy, and whether the planner ran
     *                              out of budget. Null for a product never built, a VIRTUAL one (no
     *                              build) and one last built before V52 — absent means "not recorded",
     *                              never "all live"
     * @param buildProvenanceUnavailable true when the last build ran but could not record what it
     *                              read (UD2.B2): {@code build} is then null as well, and the page
     *                              says it could not be recorded rather than that the product was
     *                              built before builds kept it. False for every other product
     */
    public record DataProductDto(
            UUID id,
            UUID projectId,
            String name,
            @Nullable String description,
            String oql,
            UUID schemaVersionId,
            ProductAccessMode accessMode,
            DataProductStatus status,
            @Nullable String snapshotId,
            @Nullable Long rowCount,
            @Nullable Instant materializedAt,
            @Nullable String lastError,
            @Nullable UUID createdBy,
            Instant createdAt,
            @Nullable UUID builtAgainstVersionId,
            String tableName,
            boolean servedOverIceberg,
            @Nullable String memberOfCube,
            @Nullable UUID originWorksheetId,
            @Nullable String originTabId,
            @Nullable String originWorksheetTitle,
            @Nullable String originTabTitle,
            List<ProductColumn> columns,
            @Nullable String createdByName,
            @Nullable BuildProvenanceDto build,
            boolean buildProvenanceUnavailable
    ) {
        /** @param table {@code p} as the tenant's {@code ProductCatalog} serves it — its name and doors */
        public static DataProductDto from(DataProduct p, ProductTable table, @Nullable String memberOfCube,
                                          OriginNames origin, @Nullable String createdByName) {
            return new DataProductDto(
                    p.id(), p.projectId(), p.name(), p.description(), p.oql(),
                    p.schemaVersionId(), p.accessMode(), p.status(), p.snapshotId(), p.rowCount(),
                    p.materializedAt(), p.lastError(), p.createdBy(), p.createdAt(),
                    p.builtAgainstVersionId(), table.sqlName(), table.servedOverIceberg(), memberOfCube,
                    p.originWorksheetId(), p.originTabId(), origin.worksheetTitle(), origin.tabTitle(),
                    table.columns(), createdByName, BuildProvenanceDto.from(BuildProvenance.parse(p.buildProvenance())),
                    BuildProvenance.isUnavailable(p.buildProvenance()));
        }
    }

    /** {@link BuildProvenance} as the API renders it. */
    public record BuildProvenanceDto(@Nullable PlanningDto planning, List<BuildLeafDto> leaves) {
        static @Nullable BuildProvenanceDto from(@Nullable BuildProvenance b) {
            if (b == null) {
                return null;
            }
            return new BuildProvenanceDto(
                    b.planning() == null ? null : new PlanningDto(b.planning().degraded(), b.planning().degradation(),
                            b.planning().tripped(), b.planning().productions(), b.planning().budget()),
                    b.leaves().stream().map(l -> new BuildLeafDto(l.datasetId(), l.datasetName(), l.repositoryName(),
                            l.read(), l.snapshotId(), l.copyAt(), l.reason())).toList());
        }
    }

    /**
     * The optimizer's account of the build's plan.
     *
     * @param degraded    its budget ran out: the plan is correct but possibly not the cheapest the
     *                    optimizer would have found
     * @param degradation {@code NONE}, {@code BEST_SO_FAR} or {@code STRUCTURAL_FALLBACK}
     * @param tripped     {@code PRODUCTION_BUDGET} or {@code WALL_CLOCK} when a guard ended planning early
     */
    public record PlanningDto(boolean degraded, @Nullable String degradation, @Nullable String tripped,
                              long productions, long budget) {}

    /**
     * One dataset the build read.
     *
     * @param read       {@code LIVE}, {@code COPY} or {@code UNKNOWN}
     * @param snapshotId for a copy, the lake snapshot read
     * @param copyAt     for a copy, when it was taken; null when not recorded (a pinned copy the dataset
     *                   has since moved past has no recorded age of its own)
     * @param reason     placement's own words when it chose between live and a copy
     */
    public record BuildLeafDto(String datasetId, @Nullable String datasetName, @Nullable String repositoryName,
                               String read, @Nullable String snapshotId, @Nullable Instant copyAt,
                               @Nullable String reason) {}
}
