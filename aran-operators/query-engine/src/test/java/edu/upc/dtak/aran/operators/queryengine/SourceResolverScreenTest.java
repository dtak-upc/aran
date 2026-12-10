package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.testing.TestProjects;
import static edu.upc.dtak.aran.operators.queryengine.QueryEngineFixtures.pinSnapshot;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard.BlockedHostException;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.nio.file.Files;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Registration stores a host that does not resolve yet, so a name can be given a link-local (or,
 * with the private-network block on, a private) record after it was saved. The live read is where
 * the stored target is dialled, so it is screened there: the query fails with the guard's message
 * and nothing is attached and no catalog is called.
 */
@DisplayName("a federated read screens its stored target before it binds it")
class SourceResolverScreenTest {

    private static final TenantContext TENANT = new TenantContext("11111111-1111-1111-1111-111111111111");
    private static final UUID DS = UUID.fromString("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeee31");
    private static final UUID REPO = UUID.fromString("11112222-3333-4444-5555-666677778831");

    private final DatasetRepository datasets = mock(DatasetRepository.class);
    private final DataRepositoryRepository repositories = mock(DataRepositoryRepository.class);
    private final GraphStore graphStore = mock(GraphStore.class);
    private final IcebergCatalogClient catalog = mock(IcebergCatalogClient.class);

    private SourceResolver.ResolutionContext resolverOver(DataRepository repo, String datasetName)
            throws Exception {
        when(datasets.findById(any(), eq(DS)))
                .thenReturn(Optional.of(new Dataset(DS, REPO, datasetName, "", null, List.of())));
        when(repositories.findById(any(), eq(REPO))).thenReturn(Optional.of(repo));
        when(graphStore.query(any(), any())).thenReturn(pinSnapshot(
                ModelFactory.createDefaultModel(), DS.toString(), "snap-1", "PARQUET", datasetName));
        QueryEngineOperator op = QueryEngineFixtures.operator().graphStore(graphStore)
                .datasets(datasets).repositories(repositories).iceberg(catalog).build();
        return op.sourceResolver.snapshotResolver(TENANT, TestProjects.DEFAULT, UUID.fromString(TENANT.value()), Map.of(),
                Files.createTempDirectory("screen-"));
    }

    @Test
    @DisplayName("an attached relational catalog is refused before it is attached")
    void relationalRefused() throws Exception {
        SourceResolver.ResolutionContext ctx = resolverOver(new RelationalDatabaseRepository(REPO,
                UUID.randomUUID(), UUID.randomUUID(), "warehouse", "", "POSTGRESQL",
                "169.254.169.254", 5432, "db", "user", "pw", "public", true), "people");

        assertThatThrownBy(() -> ctx.resolver().resolveReadExpression(DS.toString()))
                .isInstanceOf(BlockedHostException.class)
                .hasMessageContaining("link-local");
        assertThat(ctx.connectionSetup().isEmpty()).as("nothing attached").isTrue();
    }

    @Test
    @DisplayName("an Iceberg catalog is refused before the catalog is called")
    void icebergRefused() throws Exception {
        SourceResolver.ResolutionContext ctx = resolverOver(new IcebergRestRepository(REPO,
                UUID.randomUUID(), UUID.randomUUID(), "lakehouse", "", "http://169.254.169.254/catalog",
                "prod", "tok", "S3", "", "", "", ""), "db.people");

        assertThatThrownBy(() -> ctx.resolver().resolveReadExpression(DS.toString()))
                .isInstanceOf(BlockedHostException.class);
        verifyNoInteractions(catalog);
        assertThat(ctx.connectionSetup().isEmpty()).as("no secret bound").isTrue();
    }

    @Test
    @DisplayName("a metadata location the catalog names at a link-local address is refused before a secret is bound")
    void catalogNamedLocationRefused() throws Exception {
        IcebergRestRepository repo = new IcebergRestRepository(REPO, UUID.randomUUID(),
                UUID.randomUUID(), "lakehouse", "", "http://127.0.0.1:8181/catalog", "prod", "tok",
                "S3", "", "", "", "");
        when(catalog.loadTable(any(), eq("db.people"))).thenReturn(new IcebergCatalogClient.IcebergTable(
                "http://169.254.169.254/latest/v1.metadata.json", List.of(), List.of(), List.of()));
        SourceResolver.ResolutionContext ctx = resolverOver(repo, "db.people");

        assertThatThrownBy(() -> ctx.resolver().resolveReadExpression(DS.toString()))
                .isInstanceOf(BlockedHostException.class)
                .hasMessageContaining("link-local");
        assertThat(ctx.connectionSetup().isEmpty()).as("no secret bound").isTrue();
    }

    @Test
    @DisplayName("a relational host in a non-canonical numeric spelling is refused before it is attached")
    void octalSpellingRefused() throws Exception {
        // libpq reads 0177.0.0.1 as 127.0.0.1; the JVM reads it as 177.0.0.1.
        SourceResolver.ResolutionContext ctx = resolverOver(new RelationalDatabaseRepository(REPO,
                UUID.randomUUID(), UUID.randomUUID(), "warehouse", "", "POSTGRESQL",
                "0177.0.0.1", 5432, "db", "user", "pw", "public", true), "people");

        assertThatThrownBy(() -> ctx.resolver().resolveReadExpression(DS.toString()))
                .isInstanceOf(BlockedHostException.class);
        assertThat(ctx.connectionSetup().isEmpty()).as("nothing attached").isTrue();
    }

    @Test
    @DisplayName("an http(s) metadata location's bearer secret is scoped to that location's origin")
    void icebergBearerScopedToItsOrigin() throws Exception {
        IcebergRestRepository repo = new IcebergRestRepository(REPO, UUID.randomUUID(),
                UUID.randomUUID(), "lakehouse", "", "http://127.0.0.1:8181/catalog", "prod", "tok",
                "S3", "", "", "", "");
        when(catalog.loadTable(any(), eq("db.people"))).thenReturn(new IcebergCatalogClient.IcebergTable(
                "http://127.0.0.1:8443/api/iceberg/files/p/s/metadata/v1.metadata.json", List.of(), List.of(), List.of()));
        SourceResolver.ResolutionContext ctx = resolverOver(repo, "db.people");

        ctx.resolver().resolveReadExpression(DS.toString());

        java.sql.Statement stmt = mock(java.sql.Statement.class);
        ctx.connectionSetup().applyTo(stmt);
        org.mockito.ArgumentCaptor<String> sql = org.mockito.ArgumentCaptor.forClass(String.class);
        org.mockito.Mockito.verify(stmt, org.mockito.Mockito.atLeastOnce()).execute(sql.capture());
        assertThat(sql.getAllValues()).filteredOn(s -> s.contains("TYPE HTTP")).singleElement()
                .asString().endsWith(", SCOPE 'http://127.0.0.1:8443/')");
    }

    @Test
    @DisplayName("a metadata location on the local disk is refused before a secret is bound")
    void catalogNamedLocalLocationRefused() throws Exception {
        IcebergRestRepository repo = new IcebergRestRepository(REPO, UUID.randomUUID(),
                UUID.randomUUID(), "lakehouse", "", "http://127.0.0.1:8181/catalog", "prod", "tok",
                "S3", "", "", "", "");
        when(catalog.loadTable(any(), eq("db.people"))).thenReturn(new IcebergCatalogClient.IcebergTable(
                "file:///etc/aran/v1.metadata.json", List.of(), List.of(), List.of()));
        SourceResolver.ResolutionContext ctx = resolverOver(repo, "db.people");

        assertThatThrownBy(() -> ctx.resolver().resolveReadExpression(DS.toString()))
                .isInstanceOf(BlockedHostException.class)
                .hasMessageContaining("'file'");
        assertThat(ctx.connectionSetup().isEmpty()).as("no secret bound").isTrue();
    }

    @Test
    @DisplayName("a table whose metadata puts its files on the local disk is refused before a secret is bound")
    void localTableDirectoryRefused() throws Exception {
        IcebergRestRepository repo = new IcebergRestRepository(REPO, UUID.randomUUID(),
                UUID.randomUUID(), "lakehouse", "", "http://127.0.0.1:8181/catalog", "prod", "tok",
                "S3", "", "", "", "");
        when(catalog.loadTable(any(), eq("db.people"))).thenReturn(new IcebergCatalogClient.IcebergTable(
                "s3://lake/db/people/metadata/v1.metadata.json", List.of(),
                List.of("s3://lake/db/people", "/etc/aran"), List.of()));
        SourceResolver.ResolutionContext ctx = resolverOver(repo, "db.people");

        assertThatThrownBy(() -> ctx.resolver().resolveReadExpression(DS.toString()))
                .isInstanceOf(BlockedHostException.class)
                .hasMessageContaining("a local path");
        assertThat(ctx.connectionSetup().isEmpty()).as("no secret bound").isTrue();
    }
}
