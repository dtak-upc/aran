package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRefresh;
import edu.upc.dtak.aran.core.domain.DatasetRefreshRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.source.RefreshPolicy;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.time.Duration;
import java.time.Instant;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.TENANT;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * W-B4: the {@code catalog} payload says what the workbench needs to describe the schema without a
 * second call — each column's XSD range and the SQL type the {@code int_} view hands it back as,
 * each join property's trust tier, and for each source its dataset's name, default access mode,
 * whether it holds both paths, and when its copy was last refreshed.
 */
class CatalogEnrichmentTest {

    private static final String G = "http://ex.com/g/";
    private static final String XSD = "http://www.w3.org/2001/XMLSchema#";
    private static final String SALE = G + "Sale";
    private static final String CUSTOMER = G + "Customer";
    private static final UUID DS_LIVE = UUID.fromString("aaaaaaaa-0000-0000-0000-000000000001");
    private static final UUID DS_COPY = UUID.fromString("aaaaaaaa-0000-0000-0000-000000000002");
    private static final UUID DS_GONE = UUID.fromString("aaaaaaaa-0000-0000-0000-000000000003");
    private static final UUID PG = UUID.fromString("bbbbbbbb-0000-0000-0000-000000000001");
    private static final UUID BUCKET = UUID.fromString("bbbbbbbb-0000-0000-0000-000000000002");
    private static final Instant REFRESHED = Instant.parse("2026-09-29T08:15:00Z");

    private final MappingCatalogOperator catalogOperator = mock(MappingCatalogOperator.class);
    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
    private final DatasetRefreshRepository refreshes = mock(DatasetRefreshRepository.class);

    /**
     * Sale: two sources — a federated Postgres table that also holds an Every-maintained lake copy
     * (the dual-access shape), and an object-storage object copied into the lake. amount is decimal
     * on one and integer on the other, so it widens. Customer: one source whose dataset row is gone.
     */
    private static MappingCatalog catalog(List<MappingCatalog.ReferentialEdge> declared) {
        return catalog(declared, new MappingCatalog.JoinProperty(
                G + "boughtBy", SALE, CUSTOMER, G + "customerId", G + "id"));
    }

    private static MappingCatalog catalog(List<MappingCatalog.ReferentialEdge> declared,
                                          MappingCatalog.JoinProperty join) {
        var sale = new MappingCatalog.IntegratedClass(SALE, List.of(
                new MappingCatalog.SourceView(DS_LIVE.toString(), "SELECT 1",
                        Map.of(G + "amount", "amount", G + "customerId", "customer_id"), 0L, List.of(), "",
                        Map.of(G + "amount", XSD + "decimal", G + "customerId", XSD + "integer")),
                new MappingCatalog.SourceView(DS_COPY.toString(), "SELECT 1",
                        Map.of(G + "amount", "amt", G + "customerId", "cust"), 0L, List.of(), "",
                        Map.of(G + "amount", XSD + "integer", G + "customerId", XSD + "integer"))));
        var customer = new MappingCatalog.IntegratedClass(CUSTOMER, List.of(
                new MappingCatalog.SourceView(DS_GONE.toString(), "SELECT 1",
                        Map.of(G + "id", "id", G + "name", "name"), 0L, List.of(), "",
                        Map.of(G + "id", XSD + "integer"))));
        Map<String, MappingCatalog.IntegratedClass> classes = new LinkedHashMap<>();
        classes.put(SALE, sale);
        classes.put(CUSTOMER, customer);
        return new MappingCatalog(classes, List.of(join), List.of(), declared, "v3");
    }

    private JsonNode catalogPayload(MappingCatalog cat) throws Exception {
        return catalogPayload(cat, Map.of());
    }

    private JsonNode catalogPayload(MappingCatalog cat, Map<String, String> parameters) throws Exception {
        when(catalogOperator.getCatalog(any(TenantContext.class), any())).thenReturn(cat);
        when(datasets.findById(any(), eq(DS_LIVE)))
                .thenReturn(Optional.of(new Dataset(DS_LIVE, PG, "orders", "", "snap-orders")));
        when(datasets.findById(any(), eq(DS_COPY)))
                .thenReturn(Optional.of(new Dataset(DS_COPY, BUCKET, "sales_2024.parquet", "", "snap-sales")));
        when(datasets.findById(any(), eq(DS_GONE))).thenReturn(Optional.empty());
        when(repositories.findById(any(), eq(PG))).thenReturn(Optional.of(new RelationalDatabaseRepository(
                PG, UUID.randomUUID(), UUID.randomUUID(), "warehouse", "",
                "POSTGRESQL", "db-host", 5432, "db", "user", "pw", "public", true)));
        when(repositories.findById(any(), eq(BUCKET))).thenReturn(Optional.of(new ObjectStorageRepository(
                BUCKET, UUID.randomUUID(), UUID.randomUUID(), "lake", "", "MINIO",
                "http://127.0.0.1:1", "bucket", "AKID", "SEKRET", "us-east-1")));
        DatasetRefresh every = new DatasetRefresh(DS_LIVE, UUID.fromString(TENANT), PG, UUID.randomUUID(),
                UUID.randomUUID(), "orders", new RefreshPolicy.Every(Duration.ofHours(1)), REFRESHED,
                REFRESHED.plus(Duration.ofHours(1)), null);
        when(refreshes.findByDataset(any(), eq(DS_LIVE))).thenReturn(Optional.of(every));
        when(refreshes.findByDataset(any(), eq(DS_COPY))).thenReturn(Optional.empty());

        QueryEngineOperator operator = QueryEngineFixtures.operator().catalogOperator(catalogOperator)
                .datasets(datasets).repositories(repositories).refreshes(refreshes).build();
        OperatorResult result = operator.execute(TestProjects.request(TENANT, null, "catalog", parameters));
        assertThat(result.success()).as(String.valueOf(result.errorMessage())).isTrue();
        return new ObjectMapper().readTree(result.data().get("catalog"));
    }

    private static JsonNode classNamed(JsonNode payload, String name) {
        for (JsonNode c : payload.get("classes")) {
            if (c.get("name").asText().equals(name)) return c;
        }
        throw new AssertionError("no class " + name);
    }

    private static JsonNode source(JsonNode cls, UUID dataset) {
        for (JsonNode s : cls.get("sources")) {
            if (s.get("datasetId").asText().equals(dataset.toString())) return s;
        }
        throw new AssertionError("no source " + dataset);
    }

    private static JsonNode column(JsonNode source, String globalName) {
        for (JsonNode c : source.get("columns")) {
            if (c.get("globalName").asText().equals(globalName)) return c;
        }
        throw new AssertionError("no column " + globalName);
    }

    @Test
    @DisplayName("W-B4: a column carries its source's XSD range and the SQL type the class hands it back as")
    void columnsAreTyped() throws Exception {
        JsonNode sale = classNamed(catalogPayload(catalog(List.of())), "Sale");

        JsonNode liveAmount = column(source(sale, DS_LIVE), "amount");
        assertThat(liveAmount.get("xsd").asText()).isEqualTo(XSD + "decimal");
        // decimal on one source, integer on the other: the int_ view widens both to DECIMAL.
        assertThat(liveAmount.get("sqlType").asText()).isEqualTo("DECIMAL");
        assertThat(column(source(sale, DS_COPY), "amount").get("xsd").asText()).isEqualTo(XSD + "integer");
        assertThat(column(source(sale, DS_COPY), "amount").get("sqlType").asText()).isEqualTo("DECIMAL");
        assertThat(column(source(sale, DS_COPY), "customerId").get("sqlType").asText()).isEqualTo("BIGINT");

        // A range nobody recorded is unknown, not "string", and reads back as VARCHAR.
        JsonNode name = column(source(classNamed(catalogPayload(catalog(List.of())), "Customer"), DS_GONE), "name");
        assertThat(name.get("xsd").isNull()).isTrue();
        assertThat(name.get("sqlType").asText()).isEqualTo("VARCHAR");
    }

    @Test
    @DisplayName("W-B4: an accepted join is a HYPOTHESIS until the source declares it")
    void joinTierIsHypothesisByDefault() throws Exception {
        JsonNode join = catalogPayload(catalog(List.of())).get("joinProperties").get(0);

        assertThat(join.get("name").asText()).isEqualTo("boughtBy");
        assertThat(join.get("tier").asText()).isEqualTo("HYPOTHESIS");
        // No declared key, so nothing says which side is to-one: the field is absent, not guessed.
        assertThat(join.has("fkClass")).isFalse();
    }

    @Test
    @DisplayName("W-B4: a declared foreign key on the join's columns lifts its tier — the same edge cube-evidence reports")
    void declaredForeignKeyLiftsTheTier() throws Exception {
        JsonNode join = catalogPayload(catalog(List.of(new MappingCatalog.ReferentialEdge(
                SALE, List.of(G + "customerId"), CUSTOMER, List.of(G + "id"),
                MappingCatalog.Tier.DECLARED)))).get("joinProperties").get(0);

        assertThat(join.get("tier").asText()).isEqualTo("DECLARED");
        assertThat(join.get("fkClass").asText()).isEqualTo("Sale");
    }

    @Test
    @DisplayName("a join written referenced-side-first still reports the declared key, and fkClass names the foreign-key side")
    void declaredForeignKeyLiftsTheTierInTheReverseOrientation() throws Exception {
        // DeclaredEdgeResolver always orients an edge FK -> referenced key (Sale.customerId ->
        // Customer.id); the join property below is written the other way round, referenced side
        // first. Same relationship, so the same tier — and fkClass says which hop is to-one.
        JsonNode join = catalogPayload(catalog(
                List.of(new MappingCatalog.ReferentialEdge(
                        SALE, List.of(G + "customerId"), CUSTOMER, List.of(G + "id"),
                        MappingCatalog.Tier.DECLARED)),
                new MappingCatalog.JoinProperty(
                        G + "hasPurchase", CUSTOMER, SALE, G + "id", G + "customerId")))
                .get("joinProperties").get(0);

        assertThat(join.get("name").asText()).isEqualTo("hasPurchase");
        assertThat(join.get("leftClass").asText()).isEqualTo("Customer");
        assertThat(join.get("tier").asText()).isEqualTo("DECLARED");
        assertThat(join.get("fkClass").asText()).isEqualTo("Sale");
    }

    @Test
    @DisplayName("a verified edge outranks a declared one, whichever way the join is written")
    void theStrongestOrientationWins() throws Exception {
        JsonNode join = catalogPayload(catalog(
                List.of(
                        new MappingCatalog.ReferentialEdge(SALE, List.of(G + "customerId"),
                                CUSTOMER, List.of(G + "id"), MappingCatalog.Tier.DECLARED),
                        new MappingCatalog.ReferentialEdge(CUSTOMER, List.of(G + "id"),
                                SALE, List.of(G + "customerId"), MappingCatalog.Tier.VERIFIED)),
                new MappingCatalog.JoinProperty(
                        G + "boughtBy", SALE, CUSTOMER, G + "customerId", G + "id")))
                .get("joinProperties").get(0);

        assertThat(join.get("tier").asText()).isEqualTo("VERIFIED");
        assertThat(join.get("fkClass").asText()).isEqualTo("Customer");
    }

    @Test
    @DisplayName("W-B4: a source names its dataset, its default access, whether it holds both paths, and its copy's age")
    void sourcesCarryTheirDatasetFacts() throws Exception {
        JsonNode sale = classNamed(catalogPayload(catalog(List.of())), "Sale");

        JsonNode live = source(sale, DS_LIVE);
        assertThat(live.get("datasetName").asText()).isEqualTo("orders");
        assertThat(live.get("access").asText()).isEqualTo("FEDERATED");
        assertThat(live.get("dualAccess").asBoolean()).isTrue();
        assertThat(live.get("copyRefreshedAt").asText()).isEqualTo(REFRESHED.toString());

        JsonNode copy = source(sale, DS_COPY);
        assertThat(copy.get("datasetName").asText()).isEqualTo("sales_2024.parquet");
        assertThat(copy.get("access").asText()).isEqualTo("MATERIALIZED");
        assertThat(copy.get("dualAccess").asBoolean()).isFalse();
        assertThat(copy.get("copyRefreshedAt").isNull()).isTrue();
    }

    @Test
    @DisplayName("W-B4: a source whose dataset cannot be read degrades to unknowns — the catalog still answers")
    void anUnreadableDatasetDegrades() throws Exception {
        JsonNode gone = source(classNamed(catalogPayload(catalog(List.of())), "Customer"), DS_GONE);

        assertThat(gone.get("datasetName").isNull()).isTrue();
        assertThat(gone.get("access").asText()).isEqualTo("UNKNOWN");
        assertThat(gone.get("dualAccess").asBoolean()).isFalse();
        assertThat(gone.get("copyRefreshedAt").isNull()).isTrue();
    }

    @Test
    @DisplayName("enrich=false never reads a dataset, a repository or a refresh row, and leaves the four per-source facts out")
    void enrichFalseSkipsEveryDatasetRead() throws Exception {
        JsonNode payload = catalogPayload(catalog(List.of()), Map.of("enrich", "false"));

        verifyNoInteractions(datasets, repositories, refreshes);
        for (JsonNode cls : payload.get("classes")) {
            for (JsonNode source : cls.get("sources")) {
                // Absent, not UNKNOWN: nobody tried to read them.
                assertThat(source.has("datasetName")).isFalse();
                assertThat(source.has("access")).isFalse();
                assertThat(source.has("dualAccess")).isFalse();
                assertThat(source.has("copyRefreshedAt")).isFalse();
                // What the JDBC tree does read is untouched.
                assertThat(source.get("columns").size()).isPositive();
                assertThat(source.get("datasetId").asText()).isNotBlank();
            }
        }
        assertThat(payload.get("joinProperties").get(0).get("tier").asText()).isEqualTo("HYPOTHESIS");
    }

    @Test
    @DisplayName("the default catalog is enriched: the same fixture does read the dataset, repository and refresh rows")
    void theDefaultStaysEnriched() throws Exception {
        catalogPayload(catalog(List.of()));

        verify(datasets).findById(any(), eq(DS_LIVE));
        verify(repositories).findById(any(), eq(PG));
        verify(refreshes).findByDataset(any(), eq(DS_LIVE));
    }
}
