package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException.Component;
import edu.upc.dtak.aran.core.service.SchemaVersionLock;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import org.apache.jena.atlas.web.HttpException;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdfconnection.RDFConnection;
import org.apache.jena.rdfconnection.RDFConnectionFuseki;
import org.apache.jena.sparql.engine.http.QueryExceptionHTTP;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.charset.StandardCharsets;
import java.net.http.HttpTimeoutException;
import java.time.Duration;
import java.time.Instant;
import java.util.Base64;
import java.util.Optional;
import java.util.UUID;
import java.util.function.Supplier;

/**
 * Fuseki-backed implementation of the {@link GraphStore} port.
 *
 * <p>Uses the Apache Jena RDFConnection interface to interact with an isolated
 * dataset-per-tenant, named dynamically by the tenant's UUID string.
 *
 * <p>A promote writes two stores: it replaces the active graph here, then flips the version rows
 * in Postgres in one transaction. The callers hold the organisation's {@code SchemaVersionLock},
 * so promotes and rollbacks do not interleave. When the flip fails, or the written graph comes
 * back the wrong size, the previous active graph is put back from its version graph before the
 * error is rethrown, so queries keep reading the version the versions page shows.
 *
 * <p><b>Known limit:</b> a crash of the process between the graph write and the row flip is not
 * repaired at startup. Queries then read the new graph while the rows still name the old version,
 * until the next promote or rollback.
 */
@Service
@NullMarked
public class FusekiGraphStoreAdapter implements GraphStore {

    private static final Logger log = LoggerFactory.getLogger(FusekiGraphStoreAdapter.class);

    private final GraphVersionPort versionPort;
    private final SchemaVersionLock versionLock;
    private final HttpClient httpClient;
    private final String baseUrl;
    private final String username;
    private final String password;

    // No annotation defaults for the URL and credentials: a deployment missing them must fail
    // at startup rather than silently talk to localhost with admin/admin. The dev values live
    // in application.yml.
    //
    // The two timeouts have defaults. Without them a Fuseki that accepts a connection and never
    // answers holds every request and job that reads the schema graph for ever.
    public FusekiGraphStoreAdapter(GraphVersionPort versionPort,
                                   SchemaVersionLock versionLock,
                                   @Value("${aran.fuseki.base-url}") String baseUrl,
                                   @Value("${aran.fuseki.username}") String username,
                                   @Value("${aran.fuseki.password}") String password,
                                   @Value("${aran.fuseki.connect-timeout:5s}") Duration connectTimeout,
                                   @Value("${aran.fuseki.request-timeout:60s}") Duration requestTimeout) {
        this.versionPort = versionPort;
        this.versionLock = versionLock;
        this.baseUrl = baseUrl;
        this.username = username;
        this.password = password;
        // One client for provisioning and for every Jena connection, so both timeouts bound
        // both. Jena 5.2 takes a timeout for a SPARQL query but none for an update or a Graph
        // Store Protocol write, so the request timeout is added in the client, to every request.
        //
        // Redirects are deliberately not followed (the JDK default). Provisioning sends the
        // admin credentials, which a redirect could carry to whatever address it names, and a
        // 302 or 303 turns a POSTed update into a GET that writes nothing. A 3xx fails with an
        // error naming Fuseki; ARAN_FUSEKI_URL must be Fuseki's final address.
        this.httpClient = RewritingHttpClient.withDefaultTimeout(
                HttpClient.newBuilder().connectTimeout(connectTimeout).build(), requestTimeout);
    }

    private String getNormalizedBaseUrl() {
        return baseUrl.endsWith("/") ? baseUrl.substring(0, baseUrl.length() - 1) : baseUrl;
    }

    private String getDatasetUrl(TenantContext tenant) {
        return getNormalizedBaseUrl() + "/" + tenant.value();
    }

    private RDFConnection connect(TenantContext tenant) {
        return RDFConnectionFuseki.create().destination(getDatasetUrl(tenant)).httpClient(httpClient).build();
    }

    @Override
    public void provision(TenantContext tenant) {
        log.info("Provisioning Fuseki dataset for tenant: {}", tenant.value());
        String authHeader = "Basic " + Base64.getEncoder().encodeToString(
                (username + ":" + password).getBytes(StandardCharsets.UTF_8)
        );
        String form = "dbName=" + tenant.value() + "&dbType=tdb2";
        HttpRequest request = HttpRequest.newBuilder()
                .uri(URI.create(getNormalizedBaseUrl() + "/$/datasets"))
                .header("Content-Type", "application/x-www-form-urlencoded")
                .header("Authorization", authHeader)
                .POST(HttpRequest.BodyPublishers.ofString(form))
                .build();

        try {
            HttpResponse<String> response = httpClient.send(request, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 409) {
                log.warn("Fuseki dataset already exists for tenant: {}", tenant.value());
            } else if (response.statusCode() >= 300) {
                throw new RuntimeException("Failed to provision Fuseki dataset. Status: " + response.statusCode() + ", Body: " + response.body());
            } else {
                log.info("Successfully provisioned Fuseki dataset for tenant: {}", tenant.value());
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new RuntimeException("Interrupted while provisioning a Fuseki dataset", e);
        } catch (IOException e) {
            // Not an interrupt: re-setting the flag here (as this once did) would fail the next
            // blocking call on this pooled thread with a misleading "interrupted" error.
            throw new DependencyUnavailableException(Component.GRAPH_STORE,
                    "HTTP communication with Fuseki at " + getNormalizedBaseUrl()
                            + " failed while provisioning a dataset: " + describe(e), e);
        }
    }

    /**
     * Runs {@code action}; only when Fuseki answers that the tenant's dataset does not exist does
     * it provision the dataset and run the action once more. Any other failure, a timeout above
     * all, is rethrown at once: provisioning after a timeout would only wait a second time.
     */
    private <T extends @Nullable Object> T executeWithRetry(TenantContext tenant, Supplier<T> action) {
        try {
            return action.get();
        } catch (RuntimeException e) {
            if (!datasetMissing(e)) {
                throw fusekiFailure(e);
            }
            log.info("Fuseki has no dataset for tenant {}, provisioning it", tenant.value());
            try {
                provision(tenant);
            } catch (Exception pe) {
                log.error("Failed to auto-provision dataset for tenant {}", tenant.value(), pe);
            }
            try {
                return action.get();
            } catch (RuntimeException retry) {
                throw fusekiFailure(retry);
            }
        }
    }

    /**
     * Fuseki answers a query to an unknown dataset with 404, but a POST (a SPARQL update or a
     * graph write) with 405: the path then falls through to its static-file servlet, which
     * allows no POST. Every path this adapter writes to accepts a POST when the dataset exists,
     * so both statuses mean the dataset is missing. Jena reports them as one of these two types,
     * by operation kind.
     */
    static boolean datasetMissing(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            int status = t instanceof HttpException h ? h.getStatusCode()
                    : t instanceof QueryExceptionHTTP q ? q.getStatusCode()
                    : -1;
            if (status == 404 || status == 405) return true;
        }
        return false;
    }

    /**
     * A request that never got an answer — refused, timed out, cut — is a
     * {@link DependencyUnavailableException}, a 503 naming the graph store at the web boundary.
     * Jena reports that as its HTTP exception over the client's {@link IOException}; a status
     * Fuseki answered carries no such cause and stays an {@link IllegalStateException}, a 500,
     * because a Fuseki that answers with an error is not something a retry later fixes.
     */
    private RuntimeException fusekiFailure(RuntimeException e) {
        String message = "Fuseki request to " + getNormalizedBaseUrl() + " failed: " + describe(e);
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof IOException) {
                return new DependencyUnavailableException(Component.GRAPH_STORE, message, e);
            }
        }
        return new IllegalStateException(message, e);
    }

    /** Jena often wraps the HTTP client's exception without a message of its own. */
    private static String describe(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) {
            if (t instanceof HttpTimeoutException) {
                return "no answer within the configured timeout";
            }
        }
        return e.getMessage() != null ? e.getMessage() : e.toString();
    }

    private void executeWithRetry(TenantContext tenant, Runnable action) {
        executeWithRetry(tenant, () -> {
            action.run();
            return null;
        });
    }

    @Override
    public Model query(TenantContext tenant, String sparql) {
        return executeWithRetry(tenant, () -> {
            try (RDFConnection conn = connect(tenant)) {
                return conn.queryConstruct(sparql);
            }
        });
    }

    @Override
    public GraphVersion replaceDraft(TenantContext tenant, UUID projectId, Model fullGraph, AuditedActor actor) {
        UUID draftId = UUID.randomUUID();
        String draftGraphUri = SchemaGraphs.version(draftId);

        // No COPY from active: this draft fully replaces the active graph on promote.
        executeWithRetry(tenant, () -> {
            try (RDFConnection conn = connect(tenant)) {
                // Make sure the draft graph is empty before loading (defensive — UUIDs collide ~ never).
                conn.update("CLEAR SILENT GRAPH <" + draftGraphUri + ">");
                conn.load(draftGraphUri, fullGraph);
            }
        });

        // The number is the project's latest + 1, read and written under the organisation's
        // lock: two compiles of one project at once otherwise read the same latest, and the
        // second save dies on the unique (tenant, project, version number) key with its graph
        // orphaned. The graph write stays outside the lock; it is the slow part and needs no number.
        return versionLock.call(tenant, () -> {
            int nextVersion = versionPort.findLatest(tenant, projectId)
                    .map(v -> v.versionNumber() + 1).orElse(1);
            GraphVersion draft = new GraphVersion(
                    draftId,
                    tenant.uuid(),
                    projectId,
                    nextVersion,
                    "DRAFT",
                    Instant.now(),
                    actor.userId(),
                    null,
                    // No automatic note: the Versions page offers a draft's notes as the promote
                    // note, so a generated one ended up recorded as if a person had written it.
                    null
            );
            return versionPort.save(tenant, draft);
        });
    }

    @Override
    public GraphVersion promote(TenantContext tenant, UUID projectId, UUID draftVersionId, AuditedActor actor) {
        // A draft of another project is not found here: promoting it would put one project's
        // classes into another project's live graph.
        Optional<GraphVersion> draftOpt = versionPort.findById(tenant, draftVersionId)
                .filter(v -> v.projectId().equals(projectId));
        if (draftOpt.isEmpty()) {
            throw new IllegalArgumentException("Draft version not found: " + draftVersionId);
        }
        GraphVersion draft = draftOpt.get();
        if (!"DRAFT".equals(draft.status())) {
            // 409 at the web boundary: the usual way here is a promote (or a rollback's promote)
            // retried after the browser stopped waiting while the first attempt landed (J4-F11).
            throw edu.upc.dtak.aran.core.service.ConflictException.notADraft(
                    draft.versionNumber(), draft.status());
        }

        // Move the graph through the client rather than copying inside the dataset.
        //
        // This previously ran, as one update against the tenant's own dataset:
        //     CLEAR SILENT GRAPH <active> ; COPY <draft> TO <active>
        // When the live graph was ALREADY NON-EMPTY, that silently wrote only a prefix
        // of the draft — 62 of 123 triples in the reproduction, cut in the middle of one
        // subject — and reported success. Every nx:integration/ subject was lost, so
        // MappingCatalogOperator's QUERY 1 (`?intClass a nx:IntegratedResource`) matched
        // nothing and the whole model became unqueryable while the UI read "active".
        // Consistent with a same-dataset COPY reading and writing one quad index; the
        // identical update against a fresh dataset copies all 123. See finding F24.
        //
        // Reading into a Model first and PUTting it back makes the write independent of
        // the target's prior contents, and mirrors what replaceDraft already does.
        // Graph Store Protocol PUT replaces the graph, so no separate CLEAR is needed.
        Model draftGraph = readVersion(tenant, draftVersionId);
        long expectedSize = draftGraph.size();
        @Nullable GraphVersion previous = versionPort.findCurrentActive(tenant, projectId).orElse(null);
        String activeGraph = SchemaGraphs.active(projectId);

        try {
            // Inside the try: a PUT that times out on this side may still land in Fuseki, which
            // serialises writers, so the restore's PUT lands after it.
            putActive(tenant, activeGraph, draftGraph);
            // A truncated promote is worse than a failed one: it leaves a live, queryable-looking
            // schema with silently missing triples. Fail loudly instead. The count can only be
            // taken after the write, so a mismatch puts the previous graph back like a failed flip.
            long promotedSize = query(tenant, SchemaGraphs.constructAll(activeGraph)).size();
            if (promotedSize != expectedSize) {
                throw new IllegalStateException(
                        "Promotion wrote " + promotedSize + " triples into " + activeGraph + " but the draft "
                        + "version " + draftVersionId + " has " + expectedSize
                        + "; the active schema graph is incomplete and was NOT promoted cleanly.");
            }
            return versionPort.activate(tenant, projectId, draft.id(), Instant.now());
        } catch (RuntimeException e) {
            restoreActive(tenant, projectId, previous, draft, e);
            throw e;
        }
    }

    private void putActive(TenantContext tenant, String activeGraph, Model graph) {
        executeWithRetry(tenant, () -> {
            try (RDFConnection conn = connect(tenant)) {
                conn.put(activeGraph, graph);
            }
        });
    }

    /**
     * Puts back the graph of the version the rows still call ACTIVE (an empty graph when there was
     * none), so queries do not read a version the versions page does not show.
     *
     * <p>Not when the rows already name the draft: a flip that committed and then threw (the
     * connection lost at COMMIT) left the stores agreeing, and putting the previous graph back
     * would make them disagree. The retry of the promote then finds the draft ACTIVE and only
     * finishes its bookkeeping. When the rows cannot be read, the restore goes ahead.
     */
    private void restoreActive(TenantContext tenant, UUID projectId, @Nullable GraphVersion previous,
                               GraphVersion draft, RuntimeException cause) {
        try {
            if (versionPort.findCurrentActive(tenant, projectId)
                    .map(v -> v.id().equals(draft.id())).orElse(false)) {
                return;
            }
        } catch (RuntimeException unreadable) {
            cause.addSuppressed(unreadable);
        }
        try {
            putActive(tenant, SchemaGraphs.active(projectId), previous == null ? ModelFactory.createDefaultModel()
                    : readVersion(tenant, previous.id()));
        } catch (RuntimeException restoreFailure) {
            cause.addSuppressed(restoreFailure);
            log.error("Promote of schema version {} failed after the active graph was replaced, and "
                            + "putting back version {} failed too: queries read version {} while the "
                            + "versions page shows {}",
                    draft.versionNumber(), previous == null ? "(none)" : previous.versionNumber(),
                    draft.versionNumber(), previous == null ? "no active version" : previous.versionNumber(),
                    restoreFailure);
        }
    }

    @Override
    public @Nullable GraphVersion currentVersion(TenantContext tenant, UUID projectId) {
        return versionPort.findCurrentActive(tenant, projectId).orElse(null);
    }

    @Override
    public Model readVersion(TenantContext tenant, UUID versionId) {
        // Each version's triples live in their own named graph, written at draft time and
        // never mutated afterwards (promote reads this graph and PUTs it into the
        // project's live graph, leaving the source untouched). So the version graph is a
        // stable, immutable snapshot — which is why promote can safely read it back.
        return query(tenant, SchemaGraphs.constructAll(SchemaGraphs.version(versionId)));
    }

    @Override
    public void addTriples(TenantContext tenant, String graphUri, Model triples) {
        executeWithRetry(tenant, () -> {
            try (RDFConnection conn = connect(tenant)) {
                conn.load(graphUri, triples);
            }
        });
    }

    @Override
    public void clearGraph(TenantContext tenant, String graphUri) {
        executeWithRetry(tenant, () -> {
            try (RDFConnection conn = connect(tenant)) {
                conn.update("CLEAR SILENT GRAPH <" + graphUri + ">");
            }
        });
    }
}
