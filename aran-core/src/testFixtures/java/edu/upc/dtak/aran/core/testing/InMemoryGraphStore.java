package edu.upc.dtak.aran.core.testing;

import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.jspecify.annotations.Nullable;

/**
 * A {@link GraphStore} mirroring {@code FusekiGraphStoreAdapter}'s version semantics, for tests
 * that run without Fuseki.
 *
 * <p>Named graphs plus version bookkeeping: a draft is written to its own
 * {@code urn:aran:schema:version:{id}} graph and left intact by promote, which copies it into
 * the project's live graph ({@link SchemaGraphs#active}), so {@link #readVersion} is a stable snapshot and the catalog reads the
 * active graph exactly as it does against Fuseki. Every read hands back a copy and every write
 * stores one, as Fuseki's CONSTRUCT and PUT do: the compile adds provenance to the source graphs
 * it reads, and a store that handed out its own models would keep those triples.
 *
 * <p>{@link #query} answers the graph its {@code GRAPH <…>} names and never executes the SPARQL,
 * so a malformed CONSTRUCT passes here and fails only against Fuseki.
 *
 * <p>The graph map and version list are concurrent because one instance is the Spring bean every
 * test sharing an application context uses. The stored models are plain Jena models and a promote
 * is two steps, so two threads writing one graph, or promoting while another drafts, can race.
 */
public final class InMemoryGraphStore implements GraphStore {

    private static final Pattern GRAPH_URI = Pattern.compile("GRAPH <([^>]+)>");

    private final Map<String, Model> graphs = new ConcurrentHashMap<>();
    private final List<GraphVersion> versions = new CopyOnWriteArrayList<>();
    private final AtomicReference<@Nullable GraphVersion> lastDraft = new AtomicReference<>();
    private final AtomicLong lastDraftSize = new AtomicLong();

    /** Writes {@code model} as the source graph a bootstrap of {@code datasetId} would have. */
    public void stageSource(UUID datasetId, Model model) {
        graphs.put(SchemaGraphs.source(datasetId), copy(model));
    }

    public @Nullable GraphVersion lastDraft() {
        return lastDraft.get();
    }

    public long lastDraftSize() {
        return lastDraftSize.get();
    }

    @Override
    public Model query(TenantContext tenant, String sparql) {
        Matcher m = GRAPH_URI.matcher(sparql);
        Model out = ModelFactory.createDefaultModel();
        if (m.find()) {
            Model stored = graphs.get(m.group(1));
            if (stored != null) {
                out.add(stored);
            }
        }
        return out;
    }

    @Override
    public Model readVersion(TenantContext tenant, UUID versionId) {
        return copy(graphs.getOrDefault(SchemaGraphs.version(versionId),
                ModelFactory.createDefaultModel()));
    }

    @Override
    public GraphVersion replaceDraft(TenantContext tenant, UUID projectId, Model fullGraph, AuditedActor actor) {
        UUID id = UUID.randomUUID();
        int next = versions.stream().filter(v -> v.projectId().equals(projectId))
                .mapToInt(GraphVersion::versionNumber).max().orElse(0) + 1;
        graphs.put(SchemaGraphs.version(id), copy(fullGraph));
        GraphVersion draft = new GraphVersion(id, UUID.fromString(tenant.value()), projectId, next, "DRAFT",
                Instant.now(), actor.userId(), null, null);
        versions.add(draft);
        lastDraft.set(draft);
        lastDraftSize.set(fullGraph.size());
        return draft;
    }

    @Override
    public GraphVersion promote(TenantContext tenant, UUID projectId, UUID draftVersionId, AuditedActor actor) {
        GraphVersion draft = versions.stream()
                .filter(v -> v.id().equals(draftVersionId) && v.projectId().equals(projectId))
                .findFirst()
                .orElseThrow(() -> new IllegalArgumentException("Draft version not found: " + draftVersionId));
        graphs.put(SchemaGraphs.active(projectId), copy(graphs.getOrDefault(
                SchemaGraphs.version(draftVersionId), ModelFactory.createDefaultModel())));
        versions.replaceAll(v -> "ACTIVE".equals(v.status()) && v.projectId().equals(projectId)
                ? new GraphVersion(v.id(), v.tenantId(), v.projectId(), v.versionNumber(), "HISTORICAL",
                        v.createdAt(), v.createdBy(), v.promotedAt(), v.notes())
                : v);
        GraphVersion promoted = new GraphVersion(draft.id(), draft.tenantId(), projectId, draft.versionNumber(),
                "ACTIVE", draft.createdAt(), draft.createdBy(), Instant.now(), draft.notes());
        versions.replaceAll(v -> v.id().equals(draft.id()) ? promoted : v);
        return promoted;
    }

    @Override
    public @Nullable GraphVersion currentVersion(TenantContext tenant, UUID projectId) {
        return versions.stream()
                .filter(v -> "ACTIVE".equals(v.status()) && v.projectId().equals(projectId))
                .reduce((a, b) -> b).orElse(null);
    }

    @Override
    public void addTriples(TenantContext tenant, String graphUri, Model triples) {
        graphs.computeIfAbsent(graphUri, k -> ModelFactory.createDefaultModel()).add(triples);
    }

    @Override
    public void clearGraph(TenantContext tenant, String graphUri) {
        graphs.remove(graphUri);
    }

    @Override
    public void provision(TenantContext tenant) { }

    private static Model copy(Model m) {
        return ModelFactory.createDefaultModel().add(m);
    }
}
