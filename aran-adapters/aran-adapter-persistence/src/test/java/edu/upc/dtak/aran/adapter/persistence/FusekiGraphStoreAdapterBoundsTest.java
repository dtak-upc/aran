package edu.upc.dtak.aran.adapter.persistence;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.service.SchemaVersionLock;
import edu.upc.dtak.aran.core.service.ConflictException;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import org.slf4j.LoggerFactory;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.assertj.core.api.ThrowableAssert.ThrowingCallable;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;

import java.io.IOException;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.time.Duration;
import java.net.URLDecoder;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * The adapter's bounds and its auto-provision rule against a stand-in HTTP server, so they run
 * without Docker. {@link FusekiGraphStoreAdapterTest} drives a real Fuseki.
 */
@ExtendWith(MockitoExtension.class)
@DisplayName("FusekiGraphStoreAdapter bounds")
@Timeout(value = 30, threadMode = Timeout.ThreadMode.SEPARATE_THREAD)
class FusekiGraphStoreAdapterBoundsTest {

    private static final String CONSTRUCT = "CONSTRUCT { ?s ?p ?o } WHERE { ?s ?p ?o }";

    @Mock
    private GraphVersionPort versionPort;

    private static final UUID PROJECT = UUID.randomUUID();

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final AtomicInteger provisionCalls = new AtomicInteger();
    private final AtomicInteger dataCalls = new AtomicInteger();
    private final CountDownLatch release = new CountDownLatch(1);
    private HttpServer server;

    @AfterEach
    void stop() {
        release.countDown();
        if (server != null) {
            server.stop(0);
        }
    }

    /** Starts a server whose every request is answered by {@code handler}. */
    private FusekiGraphStoreAdapter adapterAgainst(Handler handler) throws IOException {
        server = HttpServer.create(new InetSocketAddress("127.0.0.1", 0), 0);
        server.setExecutor(Executors.newCachedThreadPool());
        server.createContext("/", exchange -> {
            boolean provisioning = exchange.getRequestURI().getPath().startsWith("/$/datasets");
            (provisioning ? provisionCalls : dataCalls).incrementAndGet();
            handler.handle(exchange, provisioning);
        });
        server.start();
        String url = "http://127.0.0.1:" + server.getAddress().getPort();
        return new FusekiGraphStoreAdapter(versionPort, new SchemaVersionLock(), url, "admin", "test-only",
                Duration.ofSeconds(1), Duration.ofMillis(500));
    }

    /** Accepts the request and never answers until the test ends. */
    private void stall(HttpExchange exchange, boolean provisioning) {
        try {
            release.await();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        exchange.close();
    }

    @Test
    @DisplayName("a Fuseki that accepts and never answers fails the query within the request timeout, names Fuseki, and is not followed by provisioning")
    void stalled_fuseki_fails_fast_without_provisioning() throws IOException {
        FusekiGraphStoreAdapter store = adapterAgainst(this::stall);

        long start = System.nanoTime();
        assertThatThrownBy(() -> store.query(tenant, CONSTRUCT))
                .isInstanceOf(DependencyUnavailableException.class)
                .hasMessageContaining("Fuseki")
                .hasMessageContaining("timeout");
        long elapsedMs = TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start);

        assertThat(elapsedMs).isLessThan(5_000);
        assertThat(provisionCalls.get()).isZero();
        assertThat(dataCalls.get()).isEqualTo(1);
    }

    @Test
    @DisplayName("an update against a Fuseki that accepts and never answers fails within the request timeout, without provisioning")
    void stalled_update_fails_fast_without_provisioning() throws IOException {
        FusekiGraphStoreAdapter store = adapterAgainst(this::stall);

        assertBoundedFusekiFailure(() -> store.clearGraph(tenant, "urn:aran:test"));
    }

    @Test
    @DisplayName("a Graph Store Protocol write against a Fuseki that accepts and never answers fails within the request timeout, without provisioning")
    void stalled_graph_write_fails_fast_without_provisioning() throws IOException {
        FusekiGraphStoreAdapter store = adapterAgainst(this::stall);
        Model triples = ModelFactory.createDefaultModel();
        triples.add(triples.createResource("urn:s"), triples.createProperty("urn:p"), "o");

        assertBoundedFusekiFailure(() -> store.addTriples(tenant, "urn:aran:test", triples));
    }

    private void assertBoundedFusekiFailure(ThrowingCallable call) {
        long start = System.nanoTime();
        assertThatThrownBy(call)
                .isInstanceOf(DependencyUnavailableException.class)
                .hasMessageContaining("Fuseki")
                .hasMessageContaining("timeout");
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)).isLessThan(5_000);
        assertThat(provisionCalls.get()).isZero();
        assertThat(dataCalls.get()).isEqualTo(1);
    }

    @Test
    @DisplayName("provisioning against a Fuseki that never answers fails within the request timeout and leaves the thread uninterrupted")
    void stalled_provisioning_is_bounded() throws IOException {
        FusekiGraphStoreAdapter store = adapterAgainst(this::stall);

        long start = System.nanoTime();
        assertThatThrownBy(() -> store.provision(tenant))
                .hasMessageContaining("Fuseki");
        assertThat(TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - start)).isLessThan(5_000);
        // An IOException is not an interrupt: a set flag would fail this pooled thread's next call.
        assertThat(Thread.interrupted()).isFalse();
    }

    @Test
    @DisplayName("a Fuseki that refuses the connection is a graph store that is unavailable, for a query, an update, a write and provisioning")
    void refused_connection_is_unavailable() throws IOException {
        int closedPort;
        try (var socket = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            closedPort = socket.getLocalPort();
        }
        FusekiGraphStoreAdapter store = new FusekiGraphStoreAdapter(versionPort, new SchemaVersionLock(),
                "http://127.0.0.1:" + closedPort, "admin", "test-only",
                Duration.ofSeconds(1), Duration.ofMillis(500));
        Model triples = ModelFactory.createDefaultModel();
        triples.add(triples.createResource("urn:s"), triples.createProperty("urn:p"), "o");

        for (ThrowingCallable call : java.util.List.<ThrowingCallable>of(
                () -> store.query(tenant, CONSTRUCT),
                () -> store.clearGraph(tenant, "urn:aran:test"),
                () -> store.addTriples(tenant, "urn:aran:test", triples),
                () -> store.provision(tenant))) {
            assertThatThrownBy(call)
                    .isInstanceOf(DependencyUnavailableException.class)
                    .extracting(e -> ((DependencyUnavailableException) e).component())
                    .isEqualTo(DependencyUnavailableException.Component.GRAPH_STORE);
        }
    }

    @Test
    @DisplayName("a 404 for the tenant's dataset provisions it once and runs the query again")
    void missing_dataset_is_provisioned_once() throws IOException {
        AtomicInteger provisioned = new AtomicInteger();
        FusekiGraphStoreAdapter store = adapterAgainst((exchange, provisioning) -> {
            if (provisioning) {
                provisioned.incrementAndGet();
                respond(exchange, 200, "text/plain", "");
            } else if (provisioned.get() == 0) {
                respond(exchange, 404, "text/plain", "Not Found");
            } else {
                respond(exchange, 200, "text/turtle", "<urn:s> <urn:p> <urn:o> .");
            }
        });

        Model result = store.query(tenant, CONSTRUCT);

        assertThat(result.size()).isEqualTo(1);
        assertThat(provisionCalls.get()).isEqualTo(1);
        assertThat(dataCalls.get()).isEqualTo(2);
    }

    @Test
    @DisplayName("a 405 for an update (how Fuseki answers a POST to an unknown dataset) provisions once and runs it again")
    void missing_dataset_on_update_is_provisioned_once() throws IOException {
        AtomicInteger provisioned = new AtomicInteger();
        FusekiGraphStoreAdapter store = adapterAgainst((exchange, provisioning) -> {
            if (provisioning) {
                provisioned.incrementAndGet();
                respond(exchange, 200, "text/plain", "");
            } else {
                respond(exchange, provisioned.get() == 0 ? 405 : 204, "text/plain", "");
            }
        });

        store.clearGraph(tenant, "urn:aran:test");

        assertThat(provisionCalls.get()).isEqualTo(1);
        assertThat(dataCalls.get()).isEqualTo(2);
    }

    @Test
    @DisplayName("a redirect is not followed: provisioning that answers 302 fails instead of reading as created")
    void provisioning_redirect_is_a_failure() throws IOException {
        FusekiGraphStoreAdapter store = adapterAgainst((exchange, provisioning) -> {
            exchange.getResponseHeaders().set("Location", "http://127.0.0.1:1/elsewhere");
            respond(exchange, 302, "text/plain", "");
        });

        assertThatThrownBy(() -> store.provision(tenant)).hasMessageContaining("302");
        assertThat(provisionCalls.get()).isEqualTo(1);
    }

    @Test
    @DisplayName("a failure other than a missing dataset is not followed by provisioning")
    void server_error_is_not_followed_by_provisioning() throws IOException {
        FusekiGraphStoreAdapter store = adapterAgainst(
                (exchange, provisioning) -> respond(exchange, 500, "text/plain", "boom"));

        assertThatThrownBy(() -> store.clearGraph(tenant, "urn:aran:test"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Fuseki");
        assertThat(provisionCalls.get()).isZero();
        assertThat(dataCalls.get()).isEqualTo(1);
    }

    @Test
    @DisplayName("promoting a version that is no longer a DRAFT is a NOT_A_DRAFT conflict, before Fuseki is touched (J4-F11)")
    void promoting_a_non_draft_is_a_conflict() throws IOException {
        FusekiGraphStoreAdapter store = adapterAgainst(this::stall);
        GraphVersion active = new GraphVersion(UUID.randomUUID(), UUID.fromString(tenant.value()), PROJECT, 3,
                "ACTIVE", Instant.now(), null, Instant.now(), null);
        when(versionPort.findById(eq(tenant), eq(active.id()))).thenReturn(Optional.of(active));

        assertThatThrownBy(() -> store.promote(tenant, PROJECT, active.id(), new AuditedActor(UUID.randomUUID())))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("v3 is ACTIVE")
                .extracting(e -> ((ConflictException) e).errorCode())
                .isEqualTo(ConflictException.NOT_A_DRAFT);
        assertThat(dataCalls.get()).isZero();
    }

    @Test
    @DisplayName("a promote whose active graph reads back the wrong size puts the previous version's graph back and does not flip the rows")
    void size_mismatch_restores_the_previous_graph() throws IOException {
        List<String> puts = new CopyOnWriteArrayList<>();
        FusekiGraphStoreAdapter store = adapterAgainst(promoteServer(puts, 0));
        Fixture f = promoteFixture();

        assertThatThrownBy(() -> store.promote(tenant, PROJECT, f.draft.id(), new AuditedActor(UUID.randomUUID())))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Promotion wrote 1 triples");

        assertThat(puts).hasSize(2);
        assertThat(puts.get(1)).as("the second PUT is the previous version's graph").contains("urn:prev");
        verify(versionPort, never()).activate(any(), any(), any(), any());
    }

    @Test
    @DisplayName("when putting the previous graph back fails too, the error names both versions and carries the restore failure")
    void failed_restore_is_logged_with_both_versions() throws IOException {
        List<String> puts = new CopyOnWriteArrayList<>();
        FusekiGraphStoreAdapter store = adapterAgainst(promoteServer(puts, 2));
        Fixture f = promoteFixture();

        ch.qos.logback.classic.Logger logger =
                (ch.qos.logback.classic.Logger) LoggerFactory.getLogger(FusekiGraphStoreAdapter.class);
        ListAppender<ILoggingEvent> logged = new ListAppender<>();
        logged.start();
        logger.addAppender(logged);
        try {
            assertThatThrownBy(() -> store.promote(tenant, PROJECT, f.draft.id(), new AuditedActor(UUID.randomUUID())))
                    .hasMessageContaining("Promotion wrote 1 triples")
                    .satisfies(e -> assertThat(e.getSuppressed()).hasSize(1));
        } finally {
            logger.detachAppender(logged);
        }

        assertThat(puts).hasSize(2);
        assertThat(logged.list).anySatisfy(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.ERROR);
            assertThat(event.getFormattedMessage())
                    .contains("schema version 2 failed")
                    .contains("putting back version 1 failed too");
        });
    }

    @Test
    @DisplayName("a PUT of the draft that fails is followed by putting the previous graph back: a timed-out PUT may still land")
    void failed_put_restores_the_previous_graph() throws IOException {
        List<String> puts = new CopyOnWriteArrayList<>();
        FusekiGraphStoreAdapter store = adapterAgainst(promoteServer(puts, 1));
        Fixture f = promoteFixture();

        assertThatThrownBy(() -> store.promote(tenant, PROJECT, f.draft.id(), new AuditedActor(UUID.randomUUID())))
                .isInstanceOf(IllegalStateException.class);

        assertThat(puts).hasSize(2);
        assertThat(puts.get(1)).contains("urn:prev");
        verify(versionPort, never()).activate(any(), any(), any(), any());
    }

    private record Fixture(GraphVersion previous, GraphVersion draft) {
    }

    /** v1 ACTIVE and v2 a DRAFT, as the rows hold them. */
    private Fixture promoteFixture() {
        UUID tenantId = UUID.fromString(tenant.value());
        GraphVersion previous = new GraphVersion(UUID.randomUUID(), tenantId, PROJECT, 1, "ACTIVE",
                Instant.now(), null, Instant.now(), null);
        GraphVersion draft = new GraphVersion(UUID.randomUUID(), tenantId, PROJECT, 2, "DRAFT",
                Instant.now(), null, null, null);
        when(versionPort.findById(eq(tenant), eq(draft.id()))).thenReturn(Optional.of(draft));
        when(versionPort.findCurrentActive(eq(tenant), eq(PROJECT))).thenReturn(Optional.of(previous));
        return new Fixture(previous, draft);
    }

    /**
     * A Fuseki whose draft version graph holds two triples, whose previous version graph holds one,
     * and whose active graph always reads back one triple: the truncated write a promote must catch.
     * Records each PUT's body; answers 500 to the {@code failingPut}-th PUT (1-based; 0 for none).
     */
    private Handler promoteServer(List<String> puts, int failingPut) {
        return (exchange, provisioning) -> {
            String body = new String(exchange.getRequestBody().readAllBytes(), StandardCharsets.ISO_8859_1);
            if ("PUT".equals(exchange.getRequestMethod())) {
                puts.add(body);
                respond(exchange, puts.size() == failingPut ? 500 : 204, "text/plain", "");
                return;
            }
            String query = URLDecoder.decode(
                    (exchange.getRequestURI().getRawQuery() == null ? "" : exchange.getRequestURI().getRawQuery())
                            + "&" + body, StandardCharsets.UTF_8);
            String turtle;
            if (!query.contains(SchemaGraphs.VERSION_PREFIX)) {
                turtle = "<urn:active> <urn:p> <urn:o> .";
            } else if (puts.isEmpty()) {
                turtle = "<urn:draft> <urn:p> <urn:o1> . <urn:draft> <urn:p> <urn:o2> .";
            } else {
                turtle = "<urn:prev> <urn:p> <urn:o> .";
            }
            respond(exchange, 200, "text/turtle", turtle);
        };
    }

    @FunctionalInterface
    private interface Handler {
        void handle(HttpExchange exchange, boolean provisioning) throws IOException;
    }

    private static void respond(HttpExchange exchange, int status, String contentType, String body)
            throws IOException {
        byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
        exchange.getResponseHeaders().set("Content-Type", contentType);
        exchange.sendResponseHeaders(status, bytes.length == 0 ? -1 : bytes.length);
        if (bytes.length > 0) {
            exchange.getResponseBody().write(bytes);
        }
        exchange.close();
    }
}
