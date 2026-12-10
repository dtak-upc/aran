package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.service.SchemaVersionLock;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.AfterAll;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.testcontainers.containers.GenericContainer;
import org.testcontainers.containers.wait.strategy.Wait;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Comparator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * The production graph store against a real Fuseki, the image and version the compose files run.
 * Every Spring integration test uses an in-memory graph store that never executes SPARQL, so this
 * class is what proves the adapter's SPARQL, its promote and its auto-provisioning against the
 * server they are written for.
 */
@Tag("docker")
@DisplayName("FusekiGraphStoreAdapter against a real Fuseki")
class FusekiGraphStoreAdapterTest {

    /** Throwaway: the container lives only for this class. */
    private static final String ADMIN_PASSWORD = "test-only-" + UUID.randomUUID();

    private static GenericContainer<?> fuseki;
    private static String baseUrl;

    private static final UUID PROJECT = UUID.randomUUID();

    private final InMemoryVersions versionPort = new InMemoryVersions();
    private final AuditedActor actor = new AuditedActor(UUID.randomUUID());
    private FusekiGraphStoreAdapter graphStore;
    private TenantContext tenant;

    @BeforeAll
    static void startFuseki() {
        fuseki = new GenericContainer<>("stain/jena-fuseki:5.1.0")
                .withEnv("ADMIN_PASSWORD", ADMIN_PASSWORD)
                .withExposedPorts(3030)
                .waitingFor(Wait.forHttp("/$/ping").forPort(3030).forStatusCode(200)
                        .withStartupTimeout(Duration.ofMinutes(2)));
        fuseki.start();
        baseUrl = "http://" + fuseki.getHost() + ":" + fuseki.getMappedPort(3030);
    }

    @AfterAll
    static void stopFuseki() {
        if (fuseki != null) {
            fuseki.stop();
        }
    }

    @BeforeEach
    void setUp() {
        graphStore = newStore();
        tenant = new TenantContext(UUID.randomUUID().toString());
        graphStore.provision(tenant);
    }

    private FusekiGraphStoreAdapter newStore() {
        return new FusekiGraphStoreAdapter(versionPort, new SchemaVersionLock(), baseUrl, "admin", ADMIN_PASSWORD,
                Duration.ofSeconds(5), Duration.ofSeconds(60));
    }

    @Test
    @DisplayName("should add triples, query them, create a draft, and promote it")
    void end_to_end_fuseki_flow() {
        Model model = ModelFactory.createDefaultModel();
        Resource subject = model.createResource("http://example.org/subject1");
        subject.addProperty(RDF.type, model.createResource("http://example.org/Class1"));

        String graphUri = "urn:aran:test:graph";
        graphStore.addTriples(tenant, graphUri, model);

        String sparql = "CONSTRUCT { ?s ?p ?o } WHERE { GRAPH <" + graphUri + "> { ?s ?p ?o } }";
        Model result = graphStore.query(tenant, sparql);
        assertThat(result.contains(subject, RDF.type, model.createResource("http://example.org/Class1"))).isTrue();

        // Was appendDraft until 2026-08-27; that method had no production caller and was
        // deleted, so this flow covers promote through the surviving writer.
        GraphVersion savedDraft = graphStore.replaceDraft(tenant, PROJECT, model, actor);
        assertThat(savedDraft.status()).isEqualTo("DRAFT");
        assertThat(savedDraft.versionNumber()).isEqualTo(1);

        GraphVersion promotedDraft = graphStore.promote(tenant, PROJECT, savedDraft.id(), actor);
        assertThat(promotedDraft.status()).isEqualTo("ACTIVE");

        graphStore.clearGraph(tenant, graphUri);
        Model emptyResult = graphStore.query(tenant, sparql);
        assertThat(emptyResult.isEmpty()).isTrue();
    }

    @Test
    @DisplayName("each project numbers its versions from 1 and a promote replaces only its own live graph")
    void projects_have_their_own_live_graph_and_numbering() {
        UUID other = UUID.randomUUID();
        graphStore.promote(tenant, PROJECT, graphStore.replaceDraft(tenant, PROJECT, schema("a", 2), actor).id(), actor);
        graphStore.promote(tenant, PROJECT, graphStore.replaceDraft(tenant, PROJECT, schema("a", 3), actor).id(), actor);

        GraphVersion otherV1 = graphStore.promote(tenant, other,
                graphStore.replaceDraft(tenant, other, schema("b", 1), actor).id(), actor);

        assertThat(otherV1.versionNumber()).isEqualTo(1);
        assertThat(graphStore.currentVersion(tenant, PROJECT).versionNumber()).isEqualTo(2);
        assertThat(activeGraph(tenant).size()).as("the other project's promote left this live graph").isEqualTo(6);
        assertThat(graphStore.query(tenant, SchemaGraphs.constructAll(SchemaGraphs.active(other))).size())
                .isEqualTo(2);
    }

    @Test
    @DisplayName("replaceDraft stores a fresh DRAFT without copying from active graph")
    void replace_draft_creates_fresh_draft() {
        Model model = ModelFactory.createDefaultModel();
        Resource subject = model.createResource("http://example.org/Integrated1");
        subject.addProperty(RDF.type, model.createResource("http://example.org/IntegratedClass"));

        GraphVersion draft = graphStore.replaceDraft(tenant, PROJECT, model, actor);
        assertThat(draft.status()).isEqualTo("DRAFT");
        assertThat(draft.versionNumber()).isEqualTo(1);
        assertThat(draft.createdBy()).isEqualTo(actor.userId());
        assertThat(draft.notes()).isNull();
        assertThat(graphStore.readVersion(tenant, draft.id()).isIsomorphicWith(model)).isTrue();
        assertThat(activeGraph(tenant).isEmpty()).isTrue();
    }

    @Test
    @DisplayName("provisioning creates the tenant's dataset, and provisioning it again is harmless")
    void provisioning_creates_the_dataset() throws Exception {
        assertThat(adminStatus("/$/datasets/" + tenant.value())).isEqualTo(200);

        graphStore.provision(tenant);

        assertThat(adminStatus("/$/datasets/" + tenant.value())).isEqualTo(200);
        assertThat(activeGraph(tenant).isEmpty()).isTrue();
    }

    @Test
    @DisplayName("promote over a non-empty active graph replaces it with every triple of the draft (F24 truncation guard)")
    void promote_over_a_non_empty_active_graph() {
        Model first = schema("First", 20);
        graphStore.promote(tenant, PROJECT, graphStore.replaceDraft(tenant, PROJECT, first, actor).id(), actor);
        assertThat(activeGraph(tenant).isIsomorphicWith(first)).isTrue();

        // Larger than the first and disjoint from it: the shape that once wrote only a prefix.
        Model second = schema("Second", 60);
        GraphVersion v2 = graphStore.replaceDraft(tenant, PROJECT, second, actor);
        GraphVersion promoted = graphStore.promote(tenant, PROJECT, v2.id(), actor);

        assertThat(promoted.status()).isEqualTo("ACTIVE");
        assertThat(promoted.versionNumber()).isEqualTo(2);
        Model active = activeGraph(tenant);
        assertThat(active.size()).isEqualTo(second.size());
        assertThat(active.isIsomorphicWith(second)).isTrue();
        assertThat(versionPort.findCurrentActive(tenant, PROJECT)).map(GraphVersion::id).contains(v2.id());
    }

    @Test
    @DisplayName("a row flip that fails after the graph was replaced puts the previous active graph back")
    void failed_row_flip_restores_the_previous_active_graph() {
        Model first = schema("First", 4);
        GraphVersion v1 = graphStore.promote(tenant, PROJECT, graphStore.replaceDraft(tenant, PROJECT, first, actor).id(), actor);
        GraphVersion v2 = graphStore.replaceDraft(tenant, PROJECT, schema("Second", 6), actor);

        versionPort.failActivate = true;
        assertThatThrownBy(() -> graphStore.promote(tenant, PROJECT, v2.id(), actor))
                .hasMessageContaining("simulated database failure");

        assertThat(activeGraph(tenant).isIsomorphicWith(first))
                .as("queries keep reading the version the rows still call ACTIVE").isTrue();
        assertThat(versionPort.findCurrentActive(tenant, PROJECT)).map(GraphVersion::id).contains(v1.id());
        assertThat(versionPort.findById(tenant, v2.id())).map(GraphVersion::status).contains("DRAFT");
    }

    @Test
    @DisplayName("a row flip that committed and then threw keeps the new graph: the stores already agree")
    void committed_flip_is_not_restored_over() {
        graphStore.promote(tenant, PROJECT, graphStore.replaceDraft(tenant, PROJECT, schema("First", 4), actor).id(), actor);
        Model second = schema("Second", 6);
        GraphVersion v2 = graphStore.replaceDraft(tenant, PROJECT, second, actor);

        versionPort.failAfterCommit = true;
        assertThatThrownBy(() -> graphStore.promote(tenant, PROJECT, v2.id(), actor))
                .hasMessageContaining("after the flip committed");

        assertThat(versionPort.findCurrentActive(tenant, PROJECT)).map(GraphVersion::id).contains(v2.id());
        assertThat(activeGraph(tenant).isIsomorphicWith(second))
                .as("the active graph matches the version the rows call ACTIVE").isTrue();
    }

    @Test
    @DisplayName("a failed first promote leaves the active graph empty, as it was")
    void failed_first_promote_leaves_the_active_graph_empty() {
        GraphVersion v1 = graphStore.replaceDraft(tenant, PROJECT, schema("First", 4), actor);

        versionPort.failActivate = true;
        assertThatThrownBy(() -> graphStore.promote(tenant, PROJECT, v1.id(), actor))
                .hasMessageContaining("simulated database failure");

        assertThat(activeGraph(tenant).isEmpty()).isTrue();
        assertThat(versionPort.findCurrentActive(tenant, PROJECT)).isEmpty();
    }

    @Test
    @DisplayName("two drafts created together get different version numbers and both are saved")
    void concurrent_drafts_get_distinct_numbers() throws Exception {
        versionPort.meetInFindLatest = true;
        var first = java.util.concurrent.CompletableFuture.supplyAsync(
                () -> graphStore.replaceDraft(tenant, PROJECT, schema("A", 3), actor));
        var second = java.util.concurrent.CompletableFuture.supplyAsync(
                () -> graphStore.replaceDraft(tenant, PROJECT, schema("B", 3), actor));

        GraphVersion a = first.get(30, java.util.concurrent.TimeUnit.SECONDS);
        GraphVersion b = second.get(30, java.util.concurrent.TimeUnit.SECONDS);

        assertThat(List.of(a.versionNumber(), b.versionNumber())).containsExactlyInAnyOrder(1, 2);
        assertThat(versionPort.findAll(tenant, PROJECT)).hasSize(2);
    }

    @Test
    @DisplayName("an earlier version reads back unchanged after a later one is promoted")
    void read_version_back() {
        Model first = schema("First", 5);
        GraphVersion v1 = graphStore.replaceDraft(tenant, PROJECT, first, actor);
        graphStore.promote(tenant, PROJECT, v1.id(), actor);
        graphStore.promote(tenant, PROJECT, graphStore.replaceDraft(tenant, PROJECT, schema("Second", 7), actor).id(), actor);

        assertThat(graphStore.readVersion(tenant, v1.id()).isIsomorphicWith(first)).isTrue();
        assertThat(versionPort.findById(tenant, v1.id())).map(GraphVersion::status).contains("HISTORICAL");
    }

    @Test
    @DisplayName("two tenants do not see each other's graphs")
    void tenants_are_isolated() {
        TenantContext other = new TenantContext(UUID.randomUUID().toString());
        graphStore.provision(other);

        Model mine = schema("Mine", 3);
        graphStore.promote(tenant, PROJECT, graphStore.replaceDraft(tenant, PROJECT, mine, actor).id(), actor);
        graphStore.addTriples(tenant, "urn:aran:test:shared-name", mine);

        assertThat(activeGraph(other).isEmpty()).isTrue();
        assertThat(graphStore.query(other, SchemaGraphs.constructAll("urn:aran:test:shared-name")).isEmpty()).isTrue();
        assertThat(activeGraph(tenant).isIsomorphicWith(mine)).isTrue();
    }

    @Test
    @DisplayName("a write to a tenant whose dataset does not exist provisions it and succeeds")
    void missing_dataset_is_provisioned() throws Exception {
        TenantContext fresh = new TenantContext(UUID.randomUUID().toString());
        assertThat(adminStatus("/$/datasets/" + fresh.value())).isEqualTo(404);

        Model model = schema("Fresh", 2);
        graphStore.addTriples(fresh, "urn:aran:test:fresh", model);

        assertThat(adminStatus("/$/datasets/" + fresh.value())).isEqualTo(200);
        assertThat(graphStore.query(fresh, SchemaGraphs.constructAll("urn:aran:test:fresh"))
                .isIsomorphicWith(model)).isTrue();
    }

    @Test
    @DisplayName("a SPARQL update to a tenant whose dataset does not exist provisions it and succeeds")
    void missing_dataset_is_provisioned_on_update() throws Exception {
        TenantContext fresh = new TenantContext(UUID.randomUUID().toString());

        graphStore.clearGraph(fresh, "urn:aran:test:fresh");

        assertThat(adminStatus("/$/datasets/" + fresh.value())).isEqualTo(200);
    }

    @Test
    @DisplayName("a read from a tenant whose dataset does not exist provisions it and answers empty")
    void missing_dataset_is_provisioned_on_read() throws Exception {
        TenantContext fresh = new TenantContext(UUID.randomUUID().toString());

        assertThat(activeGraph(fresh).isEmpty()).isTrue();
        assertThat(adminStatus("/$/datasets/" + fresh.value())).isEqualTo(200);
    }

    private Model activeGraph(TenantContext t) {
        return graphStore.query(t, SchemaGraphs.constructAll(SchemaGraphs.active(PROJECT)));
    }

    /** {@code n} classes, each typed and labelled: 2n triples. */
    private static Model schema(String prefix, int n) {
        Model m = ModelFactory.createDefaultModel();
        for (int i = 0; i < n; i++) {
            Resource r = m.createResource("http://example.org/" + prefix + i);
            r.addProperty(RDF.type, RDFS.Class);
            r.addProperty(RDFS.label, prefix + " " + i);
        }
        return m;
    }

    private static int adminStatus(String path) throws Exception {
        String auth = "Basic " + Base64.getEncoder()
                .encodeToString(("admin:" + ADMIN_PASSWORD).getBytes(StandardCharsets.UTF_8));
        HttpRequest request = HttpRequest.newBuilder(URI.create(baseUrl + path))
                .header("Authorization", auth).GET().build();
        try (HttpClient client = HttpClient.newHttpClient()) {
            return client.send(request, HttpResponse.BodyHandlers.discarding()).statusCode();
        }
    }

    /** The Postgres half of a version, kept in memory: this class tests the graph half. */
    private static final class InMemoryVersions implements GraphVersionPort {
        private final Map<UUID, GraphVersion> rows = new ConcurrentHashMap<>();
        /** Makes the next row flip fail, as a database error would. */
        volatile boolean failActivate;

        @Override
        public GraphVersion activate(TenantContext t, UUID projectId, UUID versionId, Instant promotedAt) {
            if (failActivate) {
                throw new IllegalStateException("simulated database failure during the row flip");
            }
            rows.replaceAll((id, v) -> v.projectId().equals(projectId) && "ACTIVE".equals(v.status())
                    && !id.equals(versionId)
                    ? new GraphVersion(v.id(), v.tenantId(), v.projectId(), v.versionNumber(), "HISTORICAL",
                            v.createdAt(), v.createdBy(), v.promotedAt(), v.notes())
                    : v);
            GraphVersion v = rows.get(versionId);
            GraphVersion active = new GraphVersion(v.id(), v.tenantId(), v.projectId(), v.versionNumber(), "ACTIVE",
                    v.createdAt(), v.createdBy(), promotedAt, v.notes());
            rows.put(versionId, active);
            if (failAfterCommit) {
                throw new IllegalStateException("simulated connection loss after the flip committed");
            }
            return active;
        }

        /** Makes the row flip commit and then throw, as a connection lost at COMMIT would. */
        volatile boolean failAfterCommit;

        /** Holds each findLatest until a second caller arrives too, or a second has passed. */
        volatile boolean meetInFindLatest;
        private final java.util.concurrent.atomic.AtomicInteger arrivedAtFindLatest =
                new java.util.concurrent.atomic.AtomicInteger();

        @Override
        public synchronized GraphVersion save(TenantContext t, GraphVersion version) {
            // Postgres' unique (tenant_id, project_id, version_number), as V56 declares it.
            boolean taken = rows.values().stream().anyMatch(v -> v.tenantId().equals(version.tenantId())
                    && v.projectId().equals(version.projectId())
                    && v.versionNumber() == version.versionNumber() && !v.id().equals(version.id()));
            if (taken) {
                throw new IllegalStateException("duplicate key: version number " + version.versionNumber());
            }
            rows.put(version.id(), version);
            return version;
        }

        @Override
        public Optional<GraphVersion> findById(TenantContext t, UUID id) {
            return Optional.ofNullable(rows.get(id)).filter(v -> v.tenantId().equals(t.uuid()));
        }

        @Override
        public Optional<GraphVersion> findCurrentActive(TenantContext t, UUID projectId) {
            return findAll(t, projectId).stream().filter(v -> "ACTIVE".equals(v.status())).findFirst();
        }

        @Override
        public Optional<GraphVersion> findLatest(TenantContext t, UUID projectId) {
            Optional<GraphVersion> latest = findAll(t, projectId).stream().findFirst();
            if (meetInFindLatest) {
                arrivedAtFindLatest.incrementAndGet();
                long deadline = System.nanoTime() + Duration.ofSeconds(1).toNanos();
                while (arrivedAtFindLatest.get() < 2 && System.nanoTime() < deadline) {
                    Thread.onSpinWait();
                }
            }
            return latest;
        }

        @Override
        public List<GraphVersion> findAll(TenantContext t, UUID projectId) {
            return rows.values().stream()
                    .filter(v -> v.tenantId().equals(t.uuid()) && v.projectId().equals(projectId))
                    .sorted(Comparator.comparingInt(GraphVersion::versionNumber).reversed())
                    .toList();
        }
    }
}
