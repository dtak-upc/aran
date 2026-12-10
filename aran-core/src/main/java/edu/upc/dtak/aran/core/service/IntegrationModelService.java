package edu.upc.dtak.aran.core.service;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.WrapperSqlValidator;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.JoinLabel;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.IntegrationRun;
import edu.upc.dtak.aran.core.domain.IntegrationRunMode;
import edu.upc.dtak.aran.core.domain.IntegrationRunStatus;
import edu.upc.dtak.aran.core.domain.MappingApplication;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelBundle;
import edu.upc.dtak.aran.core.domain.ModelConstraint;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.operator.ProgressReporter;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Ids;
import edu.upc.dtak.aran.core.util.IntegrationLinks;
import edu.upc.dtak.aran.core.util.Names;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Property;
import org.apache.jena.rdf.model.RDFNode;
import org.apache.jena.rdf.model.ResIterator;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.rdf.model.Statement;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

/**
 * The application-facing behaviour of the durable integration model.
 *
 * <p>The service owns the model's sources, alignments and constraints as tenant-scoped rows
 * and turns integration into {@code compile(model)}: it reconstructs <em>exactly</em> the
 * alignment payload the schema-integration operator consumes, with the model's per-class
 * wrappers beside it, and drives that operator's {@code compile} (or, for one new source,
 * {@code incremental-integrate}).
 *
 * <p>It calls the operator through {@link OperatorOrchestrator}, the same core-visible
 * registry {@code OperatorInvocationController} uses — so no separate {@code OperatorInvoker}
 * port is needed (the plan proposed one only as a fallback for the case where the registry
 * was application-only; it is not).
 */
@Service
@NullMarked
public class IntegrationModelService {

    private static final Logger log = LoggerFactory.getLogger(IntegrationModelService.class);

    private final IntegrationModelRepository repository;
    private final GraphStore graphStore;
    private final OperatorOrchestrator orchestrator;
    private final ObjectMapper objectMapper;
    private final DatasetRepository datasetRepository;
    /** Null only in test wirings without the repository port; see {@link #requireDatasetsOfProject}. */
    private final @Nullable DataRepositoryRepository dataRepositories;
    private final DataProductService dataProducts;
    private final SchemaGraphReader graphs;
    private final WrapperVerdicts verdicts;
    private final WrapperOutputProfiler profiler;
    private final SchemaVersionLock versionLock;

    /** Pre-Gap-2-follow-up shape, kept for the many direct test constructions: no federated
     * profiling collaborator, so a federated class's compile-tail profiling degrades to the
     * honest WARN-skip it always was. */
    public IntegrationModelService(IntegrationModelRepository repository,
                                   GraphStore graphStore,
                                   OperatorOrchestrator orchestrator,
                                   ObjectMapper objectMapper,
                                   DatasetRepository datasetRepository,
                                   DataProductService dataProducts) {
        this(repository, graphStore, orchestrator, objectMapper, datasetRepository, dataProducts,
                java.util.Optional.empty());
    }

    /** Test shape: a lock of its own, which serialises only this instance's promotes. */
    public IntegrationModelService(IntegrationModelRepository repository,
                                   GraphStore graphStore,
                                   OperatorOrchestrator orchestrator,
                                   ObjectMapper objectMapper,
                                   DatasetRepository datasetRepository,
                                   DataProductService dataProducts,
                                   java.util.Optional<DataRepositoryRepository> dataRepositoryRepository) {
        this(repository, graphStore, orchestrator, objectMapper, datasetRepository, dataProducts,
                dataRepositoryRepository, new SchemaVersionLock());
    }

    @org.springframework.beans.factory.annotation.Autowired
    public IntegrationModelService(IntegrationModelRepository repository,
                                   GraphStore graphStore,
                                   OperatorOrchestrator orchestrator,
                                   ObjectMapper objectMapper,
                                   DatasetRepository datasetRepository,
                                   DataProductService dataProducts,
                                   java.util.Optional<DataRepositoryRepository> dataRepositoryRepository,
                                   SchemaVersionLock versionLock) {
        this.versionLock = versionLock;
        this.repository = repository;
        this.graphStore = graphStore;
        this.orchestrator = orchestrator;
        this.objectMapper = objectMapper;
        this.datasetRepository = datasetRepository;
        this.dataRepositories = dataRepositoryRepository.orElse(null);
        this.dataProducts = dataProducts;
        this.graphs = new SchemaGraphReader(graphStore);
        this.verdicts = new WrapperVerdicts(repository, orchestrator, objectMapper, graphs);
        this.profiler = new WrapperOutputProfiler(graphStore, orchestrator, datasetRepository,
                dataRepositoryRepository.orElse(null));
    }

    /** The project's model, created empty on first access, with all children loaded. */
    public ModelBundle getBundle(TenantContext tenant, UUID projectId) {
        repository.getOrCreate(tenant, projectId);
        return repository.load(tenant, projectId);
    }

    /**
     * Where the model stands against the tenant's schema, so the alignments page can say it after
     * a reload instead of forgetting it (audit J4-F2, J4-F5): the draft still awaiting promotion,
     * the version the model's baseline is (an incremental add is refused STALE_INCREMENTAL_BASE
     * unless that is the ACTIVE one), the ACTIVE version itself, and each mapping's application
     * state — which accepted alignment is live, in the draft, pending or deferred.
     */
    public IntegrationState integrationState(TenantContext tenant, UUID projectId) {
        IntegrationModel model = repository.getOrCreate(tenant, projectId);
        UUID activeRun = model.activeIntegrationRunId();
        UUID baselineVersionId = activeRun == null ? null
                : repository.findRun(tenant, activeRun).map(IntegrationRun::promotedVersionId).orElse(null);
        return new IntegrationState(
                repository.latestDraftRun(tenant, model.id()).orElse(null),
                baselineVersionId,
                graphStore.currentVersion(tenant, projectId),
                repository.findMappingApplications(tenant, model.id()));
    }

    /** @see #integrationState */
    public record IntegrationState(@Nullable IntegrationRun latestDraftRun,
                                   @Nullable UUID baselineVersionId,
                                   @Nullable GraphVersion activeVersion,
                                   List<MappingApplication> applications) {}

    // ─── sources ────────────────────────────────────────────────────────────

    /**
     * Enrol a dataset in the model: verify its bootstrapped source graph exists, then
     * seed one {@link ModelSource} row per {@code rdfs:Class} in that graph, carrying the
     * class's {@code nx:wrapperSql} as the editable wrapper.
     *
     * @return the seeded (or already-present) source rows
     * @throws ResourceNotFoundException if the dataset is not one of the project's, or has no
     *         bootstrapped source graph
     */
    public List<ModelSource> addSource(TenantContext tenant, UUID projectId, UUID datasetId) {
        requireDatasetOfProject(tenant, projectId, datasetId);
        IntegrationModel model = repository.getOrCreate(tenant, projectId);

        Model sourceGraph = graphs.constructSourceGraph(tenant, datasetId);
        if (sourceGraph.isEmpty()) {
            throw new ResourceNotFoundException(
                    "No bootstrapped source graph for dataset " + datasetId
                            + ". Run the bootstrapping operator first.");
        }

        Property wrapperSql = sourceGraph.createProperty(NxVocab.WRAPPER_SQL);
        List<ModelSource> seeded = new ArrayList<>();
        ResIterator classes = sourceGraph.listSubjectsWithProperty(RDF.type, RDFS.Class);
        while (classes.hasNext()) {
            Resource cls = classes.nextResource();
            if (!cls.isURIResource()) {
                continue;
            }
            Statement sqlStmt = cls.getProperty(wrapperSql);
            String sql = sqlStmt != null && sqlStmt.getObject().isLiteral()
                    ? sqlStmt.getString() : null;
            // wrapperEdited=false: this string is a copy of what bootstrap produced, not something
            // a person wrote, so a later bootstrap over a changed source schema may replace it
            // (V47). It is the distinction that whole defect turned on.
            ModelSource source = new ModelSource(
                    UUID.randomUUID(), tenant.uuid(), model.id(),
                    datasetId, cls.getURI(), sql, null, null, false);
            seeded.add(repository.addSource(tenant, source));
        }
        log.info("Enrolled dataset {} in model {} — {} source classes seeded",
                datasetId, model.id(), seeded.size());
        return seeded;
    }

    /**
     * Re-seed every UNEDITED stored wrapper for {@code datasetId} from the graph the bootstrap
     * just wrote (V47). Called after a successful (re)bootstrap — {@code DatasetService}'s import
     * and refresh both go through the same pipeline, and on a first import there is nothing
     * enrolled yet, so this is a no-op there.
     *
     * <p>The defect this closes: {@link #addSource} seeds {@code model_source.wrapperSql} once, at
     * enrolment, and every later compile pushes that stored copy back over the freshly bootstrapped
     * one ({@code SchemaIntegrationOperator.applyWrapperOverrides}). A refresh that renames or
     * drops a source column regenerates the graph's wrapper correctly — and the next compile
     * immediately overwrote it with the enrolment-time copy, so every query over the class failed
     * with DuckDB's binder error naming a column the snapshot no longer had. An unedited seed
     * carries no user intent, so following the source is strictly better than freezing.
     *
     * <p>Best-effort by contract, like the compile tail's profiling: a re-seed problem must not
     * fail the import/refresh job that produced a perfectly good new snapshot. What it costs is
     * that the stale-seed defect survives until the next refresh, which is what a WARN is for.
     *
     * @return how many rows were re-seeded
     */
    public int reseedUneditedWrappers(TenantContext tenant, UUID datasetId) {
        try {
            Model sourceGraph = graphs.constructSourceGraph(tenant, datasetId);
            if (sourceGraph.isEmpty()) {
                return 0;
            }
            Property wrapperSql = sourceGraph.createProperty(NxVocab.WRAPPER_SQL);
            Map<String, String> byClass = new LinkedHashMap<>();
            for (Statement st : sourceGraph.listStatements(
                    null, wrapperSql, (RDFNode) null).toList()) {
                if (st.getSubject().isURIResource() && st.getObject().isLiteral()) {
                    byClass.put(st.getSubject().getURI(), st.getString());
                }
            }
            if (byClass.isEmpty()) {
                return 0;
            }
            int reseeded = repository.reseedUneditedWrappers(tenant, datasetId, byClass);
            if (reseeded > 0) {
                log.info("Re-seeded {} unedited wrapper(s) for dataset {} from the regenerated"
                        + " source graph", reseeded, datasetId);
            }
            return reseeded;
        } catch (RuntimeException e) {
            log.warn("Could not re-seed unedited wrappers for dataset {} — a later compile may"
                    + " push a stale enrolment-time wrapper over the regenerated one", datasetId, e);
            return 0;
        }
    }

    public void removeSource(TenantContext tenant, UUID projectId, UUID datasetId) {
        IntegrationModel model = repository.getOrCreate(tenant, projectId);
        repository.removeSource(tenant, model.id(), datasetId);
        // Removing a source drops integrated material underneath any promoted baseline.
        markRebuildIfBaselineExists(tenant, model.id());
    }

    /**
     * T1.8 — the model-side half of deleting a dataset (or its repository): remove the
     * enrolment, REJECT every mapping referencing the dataset's IRIs, flag the affected models
     * for rebuild, and clear the bootstrap's source graph. Without this, the next compile pushes
     * the orphaned enrolment's wrapper into the schema graph as a class over a dataset that no
     * longer exists — queries over it fail at snapshot resolution with no hint why — and the
     * orphaned ACCEPTED mappings are silently re-deferred on every run forever
     * (audit MIGRATIONS-3 + JOIN_DISCOVERY-5 + SCHEMA_BOOTSTRAPPING-10). The `model_source`
     * rows themselves also die at the database via V37's ON DELETE CASCADE — this method is the
     * semantic cleanup (mappings, flags, graph) the cascade cannot do, called BEFORE the row
     * delete so the enrolment count is still observable. Idempotent: detaching a never-enrolled
     * dataset touches nothing and flags nothing.
     */
    public void detachDataset(TenantContext tenant, UUID projectId, UUID datasetId) {
        IntegrationModel model = repository.getOrCreate(tenant, projectId);
        int removedSources = repository.removeSource(tenant, model.id(), datasetId);
        if (removedSources > 0) {
            markRebuildIfBaselineExists(tenant, model.id());
        }

        // Tenant-wide by design: findMappingsUnderIri is not model-scoped, and a mapping in any
        // model that references the dead dataset's IRIs is equally orphaned. REJECT (not delete)
        // keeps the editorial record, same as a human declining the suggestion.
        Set<UUID> touchedModels = new LinkedHashSet<>();
        for (ModelMapping mapping : repository.findMappingsUnderIri(tenant, NxVocab.SOURCE_NS + datasetId + "/")) {
            if (!ModelMapping.REJECTED.equals(mapping.status())) {
                repository.updateMappingStatus(tenant, mapping.id(), ModelMapping.REJECTED);
                touchedModels.add(mapping.modelId());
            }
        }
        // Unconditional per touched model, matching repairRenames: mapping surgery invalidates
        // whatever the model last compiled.
        touchedModels.forEach(modelId -> repository.recordModelChange(tenant, modelId, true));

        graphStore.clearGraph(tenant, SchemaGraphs.source(datasetId));

        if (removedSources > 0 || !touchedModels.isEmpty()) {
            log.info("Detached dataset {}: {} enrolment(s) removed, mappings rejected in {} model(s)",
                    datasetId, removedSources, touchedModels.size());
        }
    }

    /**
     * T2 (audit WRAPPER_VERIFY-1): a successful dataset refresh invalidates every {@code EXPANDED}
     * expansion verdict the dataset's enrolments carry — the certificate fingerprinted bytes that
     * are now gone. The rows go retryable-{@code OPAQUE} ("stale:" prefix, which
     * {@link WrapperVerdicts} picks up at the next compile), so the badge is honest
     * immediately and the verdict re-earns itself when a compile can check it. The ACTIVE graph's
     * own {@code nx:wrapperExpansion} stamp stays whatever the last compile wrote until the next
     * promote — a documented residual: the planner's own re-probe gates what an expansion may do,
     * and the graph's wrapper text and the snapshot moved together, so this is a badge-honesty
     * window, not a wrong-rows one.
     */
    public void markWrapperVerdictsStale(TenantContext tenant, UUID datasetId) {
        verdicts.markWrapperVerdictsStale(tenant, datasetId);
    }

    public void setWrapper(TenantContext tenant, UUID projectId, UUID datasetId,
                           String classIri, @Nullable String sql) {
        // The stored string is concatenated verbatim into a CREATE VIEW and executed by
        // DuckDB (DuckDbExecutor.buildDdl), so it must pass the same AST whitelist as the
        // DatasetService path. Without this, any authenticated tenant member could store
        // `SELECT * FROM read_csv_auto('/etc/passwd')` and read it back through any query.
        // A null wrapper clears the override and is not SQL, so it is left alone.
        if (sql != null) {
            WrapperSqlValidator.validate(sql);
        }
        IntegrationModel model = repository.getOrCreate(tenant, projectId);

        // The verdict is computed here, once, and saved in the same write as the sql it
        // describes (see upsertSourceWrapper's javadoc) — never a second, separately-fallible
        // write. Clearing the wrapper clears any verdict about it too: there is nothing left to
        // have been verified.
        String expansionStatus = null;
        String expansionReason = null;
        if (sql != null) {
            WrapperCheck check = verdicts.check(tenant, projectId, datasetId, classIri, sql);
            if (!check.refusals().isEmpty()) {
                throw new IllegalArgumentException(check.refusals().get(0));
            }
            expansionStatus = check.expansionStatus();
            expansionReason = check.expansionReason();
        }

        repository.upsertSourceWrapper(tenant, model.id(), datasetId, classIri, sql,
                expansionStatus, expansionReason);
        // A wrapper edit under a promoted baseline changes already-integrated material.
        // Conservative proxy for "already-integrated source": a baseline exists.
        markRebuildIfBaselineExists(tenant, model.id());
    }

    /**
     * What {@link #setWrapper} would say of this text, without writing it (UI Tier C1, audit
     * J4-F13: "Validate & Preview" showed rows, then Save refused the same text for a dropped
     * alias). The save's own checks — the AST screen, then verify-wrapper with the same excuse for
     * columns the source itself dropped — so a wrapper this passes is one Save accepts, and each
     * refusal is worded exactly as Save would throw it. Every refusal is listed, not only the first.
     *
     * <p>Costs what a save costs: on a dataset read live, verify-wrapper runs against the source.
     */
    public WrapperCheck checkWrapper(TenantContext tenant, UUID projectId, UUID datasetId, String classIri,
                                     String sql) {
        try {
            WrapperSqlValidator.validate(sql);
        } catch (IllegalArgumentException refused) {
            return new WrapperCheck(List.of(String.valueOf(refused.getMessage())), null, null);
        }
        return verdicts.check(tenant, projectId, datasetId, classIri, sql);
    }

    /**
     * A dry run's answer: what Save would refuse, in its words (empty when it would save), and the
     * verdict it would store — null when the text never reached verify-wrapper.
     */
    public record WrapperCheck(List<String> refusals, @Nullable String expansionStatus,
                               @Nullable String expansionReason) {
        public WrapperCheck {
            refusals = List.copyOf(refusals);
        }
    }

    /**
     * Count the edit, and set {@code rebuild_required} when the model has an established
     * (promoted) baseline. Counted either way: a rebuild running now has read the model without
     * this edit, and the first promote of it must not clear a mark the edit sets later.
     */
    private void markRebuildIfBaselineExists(TenantContext tenant, UUID modelId) {
        repository.recordModelChange(tenant, modelId,
                repository.latestPromotedRun(tenant, modelId).isPresent());
    }

    // ─── mappings ─────────────────────────────────────────────────────────────

    /**
     * Add a manual, already-decided (ACCEPTED) mapping.
     *
     * <p>Audit JOIN_DISCOVERY-4 — the label is mandatory here for every kind, not merely
     * recommended. {@link #acceptedAlignmentsJson} serialises a null label as {@code ""} and the
     * schema-integration operator's {@code Alignment} constructor rejects a blank one, so a single
     * label-less accept fails the <em>whole</em> compile with an error naming no mapping, on every
     * future attempt, until the row is deleted by hand. {@code AlignmentsView} disables its Add
     * button while the label box is empty, so nothing the UI can do reaches this — an API client
     * that omits the field does, and it must get a 400 now rather than a bricked model later.
     */
    public ModelMapping addMapping(TenantContext tenant, UUID projectId, String kind,
                                   String sourceIri, String targetIri,
                                   @Nullable String label, @Nullable UUID author,
                                   @Nullable String comment) {
        if (!MappingKinds.isValid(kind)) {
            throw new IllegalArgumentException(
                    "kind must be one of class|datatype|object|join — got: " + kind);
        }
        if (label == null || label.isBlank()) {
            throw new IllegalArgumentException(
                    "label must not be blank — an unlabeled alignment cannot be compiled");
        }
        if (MappingKinds.JOIN.equals(kind)) {
            rejectJoinMintingOneIri(label);
        }
        ModelBundle bundle = getBundle(tenant, projectId);
        IntegrationModel model = bundle.model();
        rejectMisshapenEnds(tenant, bundle.sources(), kind, sourceIri, targetIri);
        rejectDuplicateLabel(bundle.mappings(), kind, label, sourceIri, targetIri);
        if (MappingKinds.JOIN.equals(kind)) {
            rejectSharedRelationship(bundle.mappings(), label);
        }
        rejectUnservableShape(tenant, bundle.sources(), bundle.mappings(), kind, label, sourceIri, targetIri);
        ModelMapping mapping = new ModelMapping(
                UUID.randomUUID(), tenant.uuid(), model.id(), kind,
                sourceIri, targetIri, label, ModelMapping.ACCEPTED,
                null, author, comment, Instant.now());
        ModelMapping persisted = repository.addMapping(tenant, mapping);
        // A newly-accepted mapping is PENDING application until a run integrates it.
        repository.upsertMappingApplicationPending(tenant, model.id(), persisted.id());
        return persisted;
    }

    private static final String XSD_NS = "http://www.w3.org/2001/XMLSchema#";

    /**
     * J4-F6 — the two ends of an alignment must have the shape its kind needs: a class
     * alignment needs a class on both sides, a datatype, object or join alignment a property on
     * both sides, and an {@code xsd:} datatype is never an end at all. The Alignments view let a
     * class node be aligned with a property as "datatype"; the row saved, and every rebuild from
     * then on failed {@code INVALID_ALIGNMENT} with a full IRI — the schema-integration
     * operator's M-compliance check ({@code SchemaIntegrator.validateMCompliance}, paper §5.1).
     *
     * <p>Each end's shape is read exactly as the view draws it — {@link SourceGraphSerializer}'s
     * node type over the enrolled source graphs, the same typing the creator's offer of kinds is
     * computed from — so the door refuses precisely what the creator no longer offers. It is also
     * the reason this reads no triples itself: aran-core's Jena use is frozen debt (H-5,
     * {@code ArchitectureTest}), and the serializer is where the source graph's typing already
     * lives. An end that is no node of any enrolled source graph is left alone, as the operator
     * defers a resource that is "not yet present": it may be an integrated IRI (I2/I3 reuse folds
     * a new source into an existing concept) or belong to a source bootstrapped later. The compile
     * stays the authority; this moves its failure to the request that causes it.
     *
     * <p>Only the graphs that can hold an end are read: every source IRI of a dataset is minted
     * under {@code NxVocab.SOURCE_NS + datasetId + "/"} (the invariant {@link #detachDataset}
     * relies on), so at most two whole-graph CONSTRUCTs run per call, and none for an integrated
     * end. Reading every enrolled graph made discovery's accept loop cost sources × mappings reads.
     */
    private void rejectMisshapenEnds(TenantContext tenant, List<ModelSource> sources, String kind,
                                     String sourceIri, String targetIri) {
        rejectMisshapenEnds(kind, sourceIri, targetIri,
                endShapes(tenant, sources, List.of(sourceIri, targetIri)));
    }

    /**
     * Each IRI's node type in the enrolled source graphs that can hold it — read once for a whole
     * batch (a discovery run keeps many candidates over the same two datasets), and only the graphs
     * whose dataset an IRI is minted under. {@code sources} are the model's enrolled sources.
     */
    private Map<String, String> endShapes(TenantContext tenant, List<ModelSource> sources,
                                          Collection<String> iris) {
        Set<UUID> owners = new LinkedHashSet<>();
        for (ModelSource source : sources) {
            String prefix = NxVocab.SOURCE_NS + source.datasetId() + "/";
            if (iris.stream().anyMatch(iri -> iri.startsWith(prefix))) {
                owners.add(source.datasetId());
            }
        }
        Map<String, String> shapeOf = new HashMap<>();
        for (UUID datasetId : owners) {
            for (SourceGraphSerializer.GraphNode node : SourceGraphSerializer
                    .build(graphs.constructSourceGraph(tenant, datasetId), false).nodes()) {
                shapeOf.putIfAbsent(node.iri(), node.type());
            }
        }
        return shapeOf;
    }

    private static void rejectMisshapenEnds(String kind, String sourceIri, String targetIri,
                                            Map<String, String> shapeOf) {
        for (String iri : List.of(sourceIri, targetIri)) {
            if (iri.startsWith(XSD_NS)) {
                throw new IllegalArgumentException(iri + " is a datatype (xsd), not an element that"
                        + " can be aligned. Align a class with a class, or a property with a property.");
            }
        }
        boolean wantsClass = MappingKinds.CLASS.equals(kind);
        for (String iri : List.of(sourceIri, targetIri)) {
            String shape = shapeOf.get(iri);
            if (shape == null) {
                continue;
            }
            boolean isClass = "class".equals(shape);
            if (wantsClass && !isClass) {
                throw new IllegalArgumentException(iri + " is a property, but a class alignment"
                        + " needs a class on both sides. Align a class with a class.");
            }
            if (!wantsClass && isClass) {
                throw new IllegalArgumentException(iri + " is a class, but a " + kind
                        + " alignment needs a property on both sides. Align a property with a property.");
            }
        }
    }

    /**
     * S5-3 — the alignment label is not decoration, it IS the integrated IRI
     * ({@code SchemaIntegrator.mintIri} = {@code INTEGRATION_NS + iriFragment(label.trim())}), so
     * within one kind it is a key over the whole integrated graph. Two ACCEPTED mappings sharing
     * one label used to fold two unrelated concepts into a single IntegratedResource whose
     * {@code int_} view is a UNION ALL of unrelated tables — wrong rows, silently.
     *
     * <p>The integrator now refuses that mint, so the model would fail to compile either way; this
     * check exists so the refusal arrives at the door, on the request that creates the duplicate,
     * rather than as a failed run over a model the user believes is saved and correct.
     *
     * <p>Scope, deliberately three-fold:
     * <ul>
     *   <li><em>Within a kind</em> — a class and a property both named {@code Name} mint into
     *       disjoint uses; the paper's own §5.1 does exactly that.</li>
     *   <li><em>Over ACCEPTED rows only</em>, since {@code acceptedAlignmentsJson} is what a
     *       compile sends. A SUGGESTED candidate has minted nothing yet; a REJECTED row has given
     *       its label back.</li>
     *   <li><em>Only when the endpoints are disjoint.</em> Reusing a label to fold a THIRD source
     *       into an existing concept is not a collision, it is how the model grows: the integrator
     *       sees one side already carrying an effective IR and takes the I2/I3 reuse branch, which
     *       mints nothing (the paper's §5.2 folds {@code Full_name} under the existing {@code Name}
     *       IR this way, and every incremental add does). A same-label mapping that shares an
     *       endpoint IRI with an existing one is therefore accepted; one whose endpoints are
     *       disjoint from every same-label mapping describes a <em>different</em> concept, hits I1,
     *       and mints an IRI the first alignment already owns. That is the case refused here.
     *       Same-label mappings are kept connected by this very rule, so membership in the union
     *       of their endpoints is the connected-component test.</li>
     * </ul>
     */
    private static void rejectDuplicateLabel(List<ModelMapping> mappings, String kind,
                                             String label, String sourceIri, String targetIri) {
        String candidate = label.trim();
        Set<String> endpointsOfSameLabel = new LinkedHashSet<>();
        for (ModelMapping existing : mappings) {
            if (!kind.equals(existing.kind())) continue;
            if (!ModelMapping.ACCEPTED.equals(existing.status())) continue;
            String other = existing.label();
            if (other != null && candidate.equals(other.trim())) {
                endpointsOfSameLabel.add(existing.sourceIri());
                endpointsOfSameLabel.add(existing.targetIri());
            }
        }
        if (endpointsOfSameLabel.isEmpty()) return;
        if (endpointsOfSameLabel.contains(sourceIri) || endpointsOfSameLabel.contains(targetIri)) {
            return; // extends the concept that label already names — I2/I3 reuse, no mint.
        }
        throw new IllegalArgumentException(
                "a " + kind + " alignment labeled '" + candidate + "' already exists in this model"
                        + " over unrelated resources — the label becomes the integrated IRI, so"
                        + " these two would silently become one integrated resource over two"
                        + " different concepts. Choose a distinct label, or make this alignment"
                        + " against a resource the existing one already covers.");
    }

    /** Where {@code SchemaIntegrator.mintIri} puts an integrated IRI minted from a label. */
    private static final String INTEGRATION_NS = NxVocab.NS + "integration/";

    /**
     * Two shapes the query engine cannot serve, refused on the request that would make them: two
     * source classes of one dataset under one integrated class (their wrapper and union-member
     * views share one name, so one replaces the other), and two columns of one source class under
     * one integrated property (the class's view has one column for it, and one was dropped). The
     * integrator refuses both at compile as well; this is the same refusal at the door.
     *
     * <p>The ends that land under one integrated resource are those connected to this alignment
     * through accepted alignments of its kind: by a shared end, or by a label, which mints the
     * integrated IRI an end may name. A source IRI is minted under
     * {@code SOURCE_NS + datasetId + "/"}, and a source column's IRI is its class's IRI plus one
     * segment, so the owner of each end is read off its IRI. An end the integrator places by other
     * means (a join's auto-promoted class) is left to the compile, and so are a join's columns:
     * grouped here by a shared end, a join on a column that a datatype alignment of another label
     * also covers would be refused although the two land under different properties.
     */
    private void rejectUnservableShape(TenantContext tenant, List<ModelSource> sources,
                                       List<ModelMapping> mappings, String kind,
                                       String label, String sourceIri, String targetIri) {
        boolean classes = MappingKinds.CLASS.equals(kind);
        if (!classes && !MappingKinds.DATATYPE.equals(kind)) return;
        List<List<String>> edges = new ArrayList<>();
        edges.add(List.of(sourceIri, targetIri, INTEGRATION_NS + Names.iriFragment(label.trim())));
        for (ModelMapping m : mappings) {
            if (!kind.equals(m.kind()) || !ModelMapping.ACCEPTED.equals(m.status())) continue;
            String minted = m.label() == null ? m.sourceIri()
                    : INTEGRATION_NS + Names.iriFragment(m.label().trim());
            edges.add(List.of(m.sourceIri(), m.targetIri(), minted));
        }
        Set<String> component = new HashSet<>(edges.get(0));
        boolean grew = true;
        while (grew) {
            grew = false;
            for (List<String> edge : edges) {
                if (edge.stream().anyMatch(component::contains) && !component.containsAll(edge)) {
                    component.addAll(edge);
                    grew = true;
                }
            }
        }
        Map<String, String> endByOwner = new HashMap<>();
        for (String end : component.stream().sorted().toList()) {
            if (!end.startsWith(NxVocab.SOURCE_NS)) continue;
            String rest = end.substring(NxVocab.SOURCE_NS.length());
            if (rest.indexOf('/') < 0) continue;
            String owner = classes ? rest.substring(0, rest.indexOf('/'))
                    : end.substring(0, end.lastIndexOf('/'));
            String other = endByOwner.putIfAbsent(owner, end);
            if (other == null) continue;
            if (classes) {
                // Named only when the model enrols it: an end is the caller's text, and the
                // lookup is organisation-wide, so any other id would print the name of a
                // dataset of a project the caller may not read.
                UUID datasetId = Ids.parseOrNull(owner);
                boolean enrolled = datasetId != null
                        && sources.stream().anyMatch(s -> datasetId.equals(s.datasetId()));
                String dataset = !enrolled ? owner : datasetRepository.findById(tenant, datasetId)
                        .map(Dataset::shownName).orElse(owner);
                throw new IllegalArgumentException("'" + Names.localName(other) + "' and '"
                        + Names.localName(end) + "' are both classes of dataset '" + dataset
                        + "', and one integrated class cannot take two classes of one dataset in"
                        + " this release.");
            }
            throw new IllegalArgumentException("'" + Names.localName(other) + "' and '"
                    + Names.localName(end) + "' are both columns of class '" + Names.localName(owner)
                    + "', and one integrated property cannot take two columns of one source class.");
        }
    }

    /**
     * A join mints its datatype property {@code P_l} from the label and its relationship
     * {@code P_s} from the relationship name; named alike, both become one resource, the model
     * compiles, and every query then fails as an ambiguous join property. The integrator refuses
     * the mint too — this puts the refusal on the request that creates the mapping, as
     * {@link #rejectDuplicateLabel} does for D2's cross-mapping collision.
     */
    private static void rejectJoinMintingOneIri(String packedLabel) {
        JoinLabel join = JoinLabel.parse(packedLabel.trim());
        if (join.mintsOneIri()) {
            throw new IllegalArgumentException("the join label '" + join.label().trim()
                    + "' and its relationship name '" + join.propertyName().trim()
                    + "' would mint the same integrated IRI, but the join's datatype property and"
                    + " its relationship must be two resources — give the relationship a name"
                    + " that differs from the label.");
        }
    }

    /**
     * A relationship name is what a query writes to traverse a join, so it must name one join
     * edge. Two accepted joins of different labels that share a relationship name compile into
     * one relationship over two join columns, and the planner then refuses every query over it
     * as ambiguous. Joins sharing both label and relationship are one edge fed by several
     * sources, and stay allowed; whether they connect the same two classes only the compile can
     * tell, and it refuses the rest. {@code others} must not hold the mapping being decided.
     */
    private static void rejectSharedRelationship(List<ModelMapping> others, String packedLabel) {
        JoinLabel join = JoinLabel.parse(packedLabel.trim());
        String relationship = Names.iriFragment(join.propertyName().trim());
        String label = Names.iriFragment(join.label().trim());
        for (ModelMapping existing : others) {
            if (!MappingKinds.JOIN.equals(existing.kind())) continue;
            if (!ModelMapping.ACCEPTED.equals(existing.status())) continue;
            if (existing.label() == null || existing.label().isBlank()) continue;
            JoinLabel other = JoinLabel.parse(existing.label().trim());
            if (relationship.equals(Names.iriFragment(other.propertyName().trim()))
                    && !label.equals(Names.iriFragment(other.label().trim()))) {
                throw new IllegalArgumentException("the relationship name '"
                        + join.propertyName().trim() + "' is already the relationship of the"
                        + " accepted join labeled '" + other.label().trim() + "', and two joins"
                        + " can share a relationship name only when they share a label and"
                        + " connect the same two classes in the same direction — give this join"
                        + " another relationship name.");
            }
        }
    }

    /** How long a review reason may be: a sentence or two, as the queue shows it. */
    static final int MAX_REVIEW_COMMENT = 2000;

    /**
     * A reviewer's decision on one mapping (UI audit J3-F15, J4-F26): its status, and optionally
     * the label it is accepted under and the reason for the decision, kept in {@code comment}.
     *
     * <p>A mapping that becomes ACCEPTED here — a suggestion from the queue, or a join candidate
     * kept by {@link #keepJoinSuggestions} — meets the same label refusals {@link #addMapping} does
     * (a blank label, a join minting one IRI, D2's duplicate label): accepting from the queue used
     * to skip them, and the compile then refused the colliding mint instead, naming a full IRI.
     */
    public void reviewMapping(TenantContext tenant, UUID projectId, UUID mappingId, String status,
                              @Nullable String label, @Nullable String comment) {
        if (!ModelMapping.isValidStatus(status)) {
            throw new IllegalArgumentException(
                    "status must be one of SUGGESTED|ACCEPTED|REJECTED — got: " + status);
        }
        if (label != null && label.isBlank()) {
            throw new IllegalArgumentException("label must not be blank — an unlabeled alignment cannot be compiled");
        }
        String reason = comment == null ? null : comment.strip();
        if (reason != null && reason.length() > MAX_REVIEW_COMMENT) {
            throw new IllegalArgumentException("a review reason is at most " + MAX_REVIEW_COMMENT
                    + " characters — got " + reason.length());
        }
        ModelBundle bundle = requireMapping(tenant, projectId, mappingId);
        IntegrationModel model = bundle.model();
        ModelMapping mapping = bundle.mappings().stream()
                .filter(m -> m.id().equals(mappingId)).findFirst().orElseThrow();
        String newLabel = label == null ? null : label.trim();
        boolean relabelled = newLabel != null
                && !newLabel.equals(mapping.label() == null ? null : mapping.label().trim());
        boolean becomesAccepted = ModelMapping.ACCEPTED.equals(status)
                && (!ModelMapping.ACCEPTED.equals(mapping.status()) || relabelled);
        if (becomesAccepted) {
            String finalLabel = newLabel != null ? newLabel : mapping.label();
            if (finalLabel == null || finalLabel.isBlank()) {
                throw new IllegalArgumentException(
                        "label must not be blank — an unlabeled alignment cannot be compiled");
            }
            if (MappingKinds.JOIN.equals(mapping.kind())) {
                rejectJoinMintingOneIri(finalLabel);
                rejectSharedRelationship(bundle.mappings().stream()
                        .filter(m -> !m.id().equals(mappingId)).toList(), finalLabel);
            }
            rejectDuplicateLabel(bundle.mappings(), mapping.kind(), finalLabel,
                    mapping.sourceIri(), mapping.targetIri());
            rejectUnservableShape(tenant, bundle.sources(), bundle.mappings().stream()
                            .filter(m -> !m.id().equals(mappingId)).toList(),
                    mapping.kind(), finalLabel, mapping.sourceIri(), mapping.targetIri());
        }
        // Rejecting a currently-APPLIED mapping removes integrated material → rebuild. So does
        // relabelling one: the label is the integrated IRI, and an incremental add reuses the
        // concept the old label minted (I2/I3) while a full rebuild mints the new one — the two
        // paths would diverge silently, so only a full rebuild may follow (C2 review).
        // An ACCEPTED one that is not applied yet is counted without the mark: a rebuild running
        // now may have read it, so its promote must not clear the mark as if the draft were
        // current. A suggestion or a rejected row no compile reads, so editing it counts nothing.
        boolean applied = isApplied(tenant, mappingId);
        boolean compileInput = applied || ModelMapping.ACCEPTED.equals(mapping.status());
        boolean countsAsModelChange = compileInput && (ModelMapping.REJECTED.equals(status) || relabelled);
        if (newLabel == null && reason == null) {
            repository.updateMappingStatus(tenant, mappingId, status);
        } else {
            repository.updateMappingReview(tenant, mappingId, status, newLabel, reason);
        }
        // Counted after the write: a run reads the counter before the model, so a rebuild that
        // starts between the two either reads the old counter or already sees the edit.
        if (countsAsModelChange) {
            repository.recordModelChange(tenant, model.id(), applied);
        }
        // Accepting a mapping (re)enters it into the PENDING application queue — when the accept
        // changes something. Re-accepting an accepted row under its own label is a no-op: it must
        // not turn a compiled alignment back into a pending one (and hide that it is applied).
        if (becomesAccepted) {
            repository.upsertMappingApplicationPending(tenant, model.id(), mappingId);
        }
    }

    /** One join-discovery candidate to keep for review: its two columns, label and evidence JSON. */
    public record JoinSuggestion(String iriA, String iriB, String label, @Nullable String evidenceJson) {}

    /** How many candidates one discovery run may keep — the queue is for reading, not a dump. */
    static final int MAX_KEPT_JOIN_SUGGESTIONS = 200;
    private static final int MAX_EVIDENCE_JSON = 8_192;

    /**
     * Keep a discovery run's candidates as SUGGESTED join mappings (UI audit J4-F26), so the review
     * stage lists them with their evidence after the modal closes — they used to live only there.
     *
     * <p>A pair the model already holds a join for, in either direction and whatever its status, is
     * not proposed again: an accepted one is done, a suggested one is already queued, and a rejected
     * one stays rejected (the queue's memory, J3-P7). Each candidate's ends must be properties, as
     * {@link #addMapping} requires of a join (J4-F6). Answers, for every candidate pair, the row that
     * now stands for it — the kept one or the one that was already there — so the caller can accept
     * exactly that row.
     */
    public List<ModelMapping> keepJoinSuggestions(TenantContext tenant, UUID projectId,
                                                  List<JoinSuggestion> candidates, @Nullable UUID author) {
        if (candidates.size() > MAX_KEPT_JOIN_SUGGESTIONS) {
            throw new IllegalArgumentException("at most " + MAX_KEPT_JOIN_SUGGESTIONS
                    + " join candidates can be kept at once — got " + candidates.size()
                    + "; raise the minimum join score to narrow the run");
        }
        for (JoinSuggestion c : candidates) {
            if (c.iriA() == null || c.iriA().isBlank() || c.iriB() == null || c.iriB().isBlank()) {
                throw new IllegalArgumentException("a join candidate needs both of its columns (iriA, iriB)");
            }
            if (c.label() == null || c.label().isBlank()) {
                throw new IllegalArgumentException("a join candidate needs a label");
            }
            if (c.evidenceJson() != null && c.evidenceJson().length() > MAX_EVIDENCE_JSON) {
                throw new IllegalArgumentException("a join candidate's evidence is at most "
                        + MAX_EVIDENCE_JSON + " characters");
            }
            readEvidence(c.evidenceJson());
        }
        ModelBundle bundle = getBundle(tenant, projectId);
        IntegrationModel model = bundle.model();
        Set<String> iris = new LinkedHashSet<>();
        candidates.forEach(c -> { iris.add(c.iriA()); iris.add(c.iriB()); });
        Map<String, String> shapeOf = endShapes(tenant, bundle.sources(), iris);
        for (JoinSuggestion c : candidates) {
            rejectMisshapenEnds(MappingKinds.JOIN, c.iriA(), c.iriB(), shapeOf);
        }

        List<ModelMapping> existing = new ArrayList<>(bundle.mappings());
        Map<UUID, ModelMapping> answered = new LinkedHashMap<>();
        for (JoinSuggestion c : candidates) {
            ModelMapping standing = existing.stream()
                    .filter(m -> MappingKinds.JOIN.equals(m.kind()) && samePair(m, c.iriA(), c.iriB()))
                    .findFirst()
                    .orElse(null);
            if (standing == null) {
                standing = repository.addMapping(tenant, new ModelMapping(
                        UUID.randomUUID(), tenant.uuid(), model.id(), MappingKinds.JOIN,
                        c.iriA(), c.iriB(), c.label().trim(), ModelMapping.SUGGESTED,
                        c.evidenceJson(), author, null, Instant.now()));
                existing.add(standing);
            }
            answered.putIfAbsent(standing.id(), standing);
        }
        return List.copyOf(answered.values());
    }

    private static boolean samePair(ModelMapping m, String iriA, String iriB) {
        return (m.sourceIri().equals(iriA) && m.targetIri().equals(iriB))
                || (m.sourceIri().equals(iriB) && m.targetIri().equals(iriA));
    }

    /** Evidence is stored as JSON (a jsonb column): refuse a candidate whose evidence is not an object. */
    private void readEvidence(@Nullable String evidenceJson) {
        if (evidenceJson == null || evidenceJson.isBlank()) {
            return;
        }
        try {
            if (!objectMapper.readTree(evidenceJson).isObject()) {
                throw new IllegalArgumentException("a join candidate's evidence must be a JSON object");
            }
        } catch (com.fasterxml.jackson.core.JacksonException e) {
            throw new IllegalArgumentException("a join candidate's evidence is not valid JSON", e);
        }
    }

    public void deleteMapping(TenantContext tenant, UUID projectId, UUID mappingId) {
        ModelBundle bundle = requireMapping(tenant, projectId, mappingId);
        IntegrationModel model = bundle.model();
        ModelMapping mapping = bundle.mappings().stream()
                .filter(m -> m.id().equals(mappingId)).findFirst().orElseThrow();
        // Deleting a currently-APPLIED mapping removes integrated material → rebuild. An ACCEPTED
        // one is counted without the mark, for a rebuild that read it before it went; a
        // suggestion or a rejected row no compile reads. Read before the delete removes the
        // application row, counted after it, as in reviewMapping.
        boolean applied = isApplied(tenant, mappingId);
        boolean compileInput = applied || ModelMapping.ACCEPTED.equals(mapping.status());
        repository.deleteMapping(tenant, mappingId);
        if (compileInput) {
            repository.recordModelChange(tenant, model.id(), applied);
        }
    }

    /**
     * Resolve a by-id mapping inside the project the URL names, returning that project's bundle.
     *
     * <p>The repository's by-id writes match on tenant and id only, so without this a project the
     * caller can see is a door to every mapping in the tenant — and {@code GET /api/jobs} used to
     * hand out other projects' {@code appliedMappingIds}. "Not this project's" is
     * {@link ResourceNotFoundException}, 404, the answer {@code DataProductService.get(tenant,
     * projectId, id)} gives a product (S2-1).
     */
    private ModelBundle requireMapping(TenantContext tenant, UUID projectId, UUID mappingId) {
        ModelBundle bundle = repository.load(tenant, projectId);
        if (bundle.mappings().stream().noneMatch(m -> m.id().equals(mappingId))) {
            throw new ResourceNotFoundException("alignment " + mappingId + " not found");
        }
        return bundle;
    }

    /** {@link #requireMapping} for constraints: the row, when it is the URL project's. */
    private ModelConstraint requireConstraint(TenantContext tenant, UUID projectId, UUID constraintId) {
        return repository.load(tenant, projectId).constraints().stream()
                .filter(c -> c.id().equals(constraintId))
                .findFirst()
                .orElseThrow(() -> new ResourceNotFoundException(
                        "constraint " + constraintId + " not found"));
    }

    private boolean isApplied(TenantContext tenant, UUID mappingId) {
        return repository.findMappingApplication(tenant, mappingId)
                .map(a -> a.state() == edu.upc.dtak.aran.core.domain.MappingApplicationState.APPLIED)
                .orElse(false);
    }

    /**
     * Ask the schema-integration operator to suggest datatype-property alignments for a
     * pair of enrolled datasets, and persist each as a {@code SUGGESTED} mapping with the
     * suggestion's scores kept as {@code evidence}. Suggestions for a pair already
     * decided (an existing row on the same {@code (kind, source, target)}) are skipped by
     * the repository's idempotent insert.
     *
     * @return the persisted suggestion rows (existing rows are returned unchanged)
     * @throws ResourceNotFoundException if either dataset is not one of the project's
     */
    public List<ModelMapping> suggest(TenantContext tenant, UUID projectId,
                                      UUID leftDatasetId, UUID rightDatasetId,
                                      @Nullable UUID author) {
        requireDatasetOfProject(tenant, projectId, leftDatasetId);
        requireDatasetOfProject(tenant, projectId, rightDatasetId);
        IntegrationModel model = repository.getOrCreate(tenant, projectId);

        Map<String, String> params = new LinkedHashMap<>();
        params.put("datasetIdA", leftDatasetId.toString());
        params.put("datasetIdB", rightDatasetId.toString());
        OperatorRequest request = new OperatorRequest(
                tenant.value(), author, "suggest-alignments", params);
        OperatorResult result = orchestrator.execute("schema-integration", request);
        if (!result.success()) {
            throw new JobFailureException(
                    result.errorCodeOr("SUGGEST_FAILED"),
                    result.errorMessageOr("suggestion failed"));
        }

        List<ModelMapping> persisted = new ArrayList<>();
        String candidatesJson = result.data().getOrDefault("candidates", "[]");
        try {
            JsonNode arr = objectMapper.readTree(candidatesJson);
            for (JsonNode c : arr) {
                String iriA = c.path("iriA").asText("");
                String iriB = c.path("iriB").asText("");
                if (iriA.isBlank() || iriB.isBlank()) {
                    continue;
                }
                String label = c.path("label").asText(null);
                ModelMapping suggestion = new ModelMapping(
                        UUID.randomUUID(), tenant.uuid(), model.id(),
                        MappingKinds.DATATYPE, iriA, iriB, label,
                        ModelMapping.SUGGESTED, c.toString(), author, null, Instant.now());
                persisted.add(repository.addMapping(tenant, suggestion));
            }
        } catch (com.fasterxml.jackson.core.JacksonException ex) {
            throw new IllegalStateException("suggest-alignments returned malformed candidates JSON", ex);
        }
        return persisted;
    }

    // ─── constraints ────────────────────────────────────────────────────────

    /**
     * Add an (initially unenforced) constraint after validating its expression against the
     * class's global columns via the query engine ({@code validate-constraint}). An invalid
     * expression — bad SQL, unknown column, or an injection attempt — is rejected as a 400
     * (the {@link IllegalArgumentException} maps to RFC-7807 in the app layer) carrying
     * DuckDB's own parse message.
     */
    public ModelConstraint addConstraint(TenantContext tenant, UUID projectId,
                                         String classIri, String expression) {
        validateExpression(tenant, projectId, classIri, expression);
        IntegrationModel model = repository.getOrCreate(tenant, projectId);
        ModelConstraint constraint = new ModelConstraint(
                UUID.randomUUID(), tenant.uuid(), model.id(),
                classIri, expression, false, Instant.now(), ModelConstraint.MANUAL);
        return repository.addConstraint(tenant, constraint);
    }

    private void validateExpression(TenantContext tenant, UUID projectId, String classIri, String expression) {
        Map<String, String> params = new LinkedHashMap<>();
        params.put("projectId", projectId.toString());
        params.put("classIri", classIri);
        params.put("expression", expression);
        OperatorRequest request = new OperatorRequest(
                tenant.value(), null, "validate-constraint", params);
        OperatorResult result = orchestrator.execute("query-engine", request);
        if (!result.success()) {
            throw new IllegalArgumentException(
                    result.errorMessageOr("invalid constraint expression"));
        }
    }

    /**
     * Flip a constraint's {@code enforced} flag — <b>except that a {@code DISCOVERED} candidate can
     * never be turned ON</b> (V43).
     *
     * <p>LIMA states a denial constraint over a PAIR of tuples ({@code t1.a = t2.a & t1.b <> t2.b});
     * a {@link ModelConstraint} is a predicate over ONE row, and {@link #translateLimaExpression}
     * has no tuple identity to preserve because LIMA's rendered string never carried one. The
     * persisted text is therefore the constraint instantiated at {@code t1 = t2}: a valid weakening,
     * fine to SHOW a reviewer as evidence, but not the guarantee LIMA found. Enforcing it splices
     * that text into the {@code int_} view's WHERE and the {@code q_} quarantine's WHERE … IS NOT
     * TRUE, where it is either constant-TRUE (filters nothing, so the accept affordance promises
     * what it cannot deliver) or constant-FALSE (quarantines the entire class), and is NULL — hence
     * quarantined — on every NULL-bearing row either way. Until enforcement understands inter-tuple
     * semantics, the honest state for a discovered candidate is display-only.
     *
     * <p>Disabling stays allowed in both directions: the block is about not creating a filter the
     * engine would mis-apply, so a row that is already enforced (a pre-block one, or a MANUAL one)
     * must always be switchable off. {@code MANUAL} constraints are untouched by this method.
     */
    public void setConstraintEnforced(TenantContext tenant, UUID projectId,
                                      UUID constraintId, boolean enforced) {
        // The refusal reads the resolved row. It used to re-scan the URL project's list and fall
        // through on a miss, so naming another project's URL enforced that project's candidate.
        ModelConstraint constraint = requireConstraint(tenant, projectId, constraintId);
        if (enforced && ModelConstraint.DISCOVERED.equals(constraint.origin())) {
            throw new IllegalArgumentException(
                    "A discovered constraint is evidence only and cannot be enforced:"
                    + " constraint discovery states its result over a PAIR of rows, and"
                    + " enforcement can only apply a single-row filter, so what is stored"
                    + " here is the candidate collapsed to one row — not the constraint"
                    + " that was found. Enforcing it would filter nothing (or everything)"
                    + " and would quarantine every NULL-bearing row. Inter-tuple enforcement"
                    + " is not implemented; author an equivalent single-row constraint by"
                    + " hand to enforce one.");
        }
        if (enforced) {
            checkEnforceable(tenant, projectId, constraint);
        }
        repository.setConstraintEnforced(tenant, constraintId, enforced);
    }

    /**
     * Enforcing re-checks the rule against the class as it is served now, and then runs it once
     * over the class's rows with the {@code constraint-impact} probe. The save-time check cannot
     * stand in for either: it accepts a rule unchecked while its class is not promoted, and it
     * plans the rule over an empty probe, so an error that needs a real row (a cast one value
     * cannot take) only appeared once the rule was enforced — on every query of the class, for
     * every member, with a message that did not name the rule. The probe runs over every row
     * the class's sources emit, not only the rows its other rules keep. On a live class it is
     * one query on the source.
     */
    private void checkEnforceable(TenantContext tenant, UUID projectId, ModelConstraint constraint) {
        Map<String, String> params = new LinkedHashMap<>();
        params.put("projectId", projectId.toString());
        params.put("classIri", constraint.classIri());
        params.put("expression", constraint.expression());
        OperatorResult validation = orchestrator.execute("query-engine",
                new OperatorRequest(tenant.value(), null, "validate-constraint", params));
        if (!validation.success()) {
            throw cannotEnforce(constraint, validation.errorMessageOr("the engine refused it"));
        }
        if (!"true".equals(validation.data().get("validated"))) {
            throw notServed(constraint);
        }
        // Over every row, no other rule applied: the quarantine view evaluates each rule on every
        // row, so a rule that fails only on a row another rule sets aside still breaks it.
        params.put("allRows", "true");
        OperatorResult impact = orchestrator.execute("query-engine",
                new OperatorRequest(tenant.value(), null, "constraint-impact", params));
        if (!impact.success()) {
            throw cannotEnforce(constraint, impact.errorMessageOr("the engine could not run it"));
        }
        if (!"ok".equals(impact.data().get("status"))) {
            throw notServed(constraint);
        }
    }

    private static IllegalArgumentException cannotEnforce(ModelConstraint constraint, String reason) {
        return new IllegalArgumentException("The rule '" + constraint.expression()
                + "' cannot be enforced: " + reason);
    }

    private static IllegalArgumentException notServed(ModelConstraint constraint) {
        return new IllegalArgumentException("The rule '" + constraint.expression()
                + "' cannot be enforced yet: its class is not in the active schema version, so the"
                + " rule cannot be checked against the rows it would filter. Promote a schema"
                + " version that includes the class first.");
    }

    public void deleteConstraint(TenantContext tenant, UUID projectId, UUID constraintId) {
        requireConstraint(tenant, projectId, constraintId);
        repository.deleteConstraint(tenant, constraintId);
    }

    // ─── validate (what a rebuild would produce, nothing written) ─────────────

    /** One integrated class a compile would produce: its IRI, the name OQL uses, its sources. */
    public record IntegratedClassPreview(String iri, String name, List<String> sourceClasses) {}

    /** One accepted alignment a compile would defer, with the integrator's reason (J4-F8). */
    public record DeferredAlignment(@Nullable UUID mappingId, String iriA, String iriB, String label,
                                    String type, String reason, @Nullable String classA,
                                    @Nullable String classB) {}

    /**
     * What a rebuild would produce right now, without writing anything (UI audit J4-P5 "compile
     * validates", J4-F8). {@code status} is {@code ok}, {@code empty} (no source is enrolled) or
     * {@code invalid} — an alignment the integrator refuses outright, or a source with no schema —
     * with the operator's code and sentence; the lists are empty unless {@code ok}.
     */
    public record ModelValidation(String status, @Nullable String errorCode, @Nullable String message,
                                  Map<String, String> detail,
                                  List<IntegratedClassPreview> integratedClasses,
                                  List<UUID> appliedMappingIds, List<DeferredAlignment> deferred) {
        static ModelValidation notOk(String status, @Nullable String code, @Nullable String message) {
            return notOk(status, code, message, Map.of());
        }

        static ModelValidation notOk(String status, @Nullable String code, @Nullable String message,
                                     Map<String, String> detail) {
            return new ModelValidation(status, code, message, detail, List.of(), List.of(), List.of());
        }
    }

    /**
     * Run the integration a rebuild would run — the same enrolled sources and accepted alignments
     * — and report it, without starting a run, superseding a draft or writing a graph. Reads only
     * the enrolled source schemas (no data, no wrapper verify, no profiling), which is what makes
     * it cheap enough to ask before every compile.
     */
    public ModelValidation validateModel(TenantContext tenant, UUID projectId) {
        ModelBundle bundle = getBundle(tenant, projectId);
        List<String> datasetIds = distinctDatasetIds(bundle.sources());
        if (datasetIds.isEmpty()) {
            return ModelValidation.notOk("empty", null, "No source is enrolled in this model yet.");
        }
        // The compile's own refusals that read graphs only, asked first, so a green Check is not
        // followed by a compile that fails on one of them.
        try {
            requireDatasetsOfProject(tenant, projectId,
                    bundle.sources().stream().map(ModelSource::datasetId).distinct().toList());
            verdicts.rejectStaleEditedWrappers(tenant, projectId, bundle.sources());
        } catch (JobFailureException refused) {
            return ModelValidation.notOk("invalid", refused.errorCode(), refused.getMessage(), refused.detail());
        }
        Map<String, String> params = new LinkedHashMap<>();
        params.put("projectId", projectId.toString());
        params.put("sourceDatasetIds", toJson(datasetIds));
        params.put("alignments", acceptedAlignmentsJson(bundle.mappings()).toString());
        OperatorResult result = orchestrator.execute("schema-integration",
                new OperatorRequest(tenant.value(), null, "validate", params));
        if (!result.success()) {
            return ModelValidation.notOk("invalid", result.errorCode(), result.errorMessage(),
                    JobFailureException.detailOf(result.data()));
        }
        try {
            List<IntegratedClassPreview> classes = new ArrayList<>();
            for (JsonNode c : objectMapper.readTree(result.data().getOrDefault("integratedClasses", "[]"))) {
                List<String> members = new ArrayList<>();
                c.path("sourceClasses").forEach(m -> members.add(m.asText()));
                classes.add(new IntegratedClassPreview(c.path("iri").asText(), c.path("name").asText(), members));
            }
            List<DeferredAlignment> deferred = new ArrayList<>();
            for (JsonNode d : objectMapper.readTree(result.data().getOrDefault("unusedAlignments", "[]"))) {
                String id = d.path("mappingId").asText("");
                deferred.add(new DeferredAlignment(id.isBlank() ? null : UUID.fromString(id),
                        d.path("iriA").asText(), d.path("iriB").asText(), d.path("label").asText(),
                        d.path("type").asText(), d.path("reason").asText(DEFAULT_DEFERRAL_REASON),
                        d.hasNonNull("classA") ? d.path("classA").asText() : null,
                        d.hasNonNull("classB") ? d.path("classB").asText() : null));
            }
            return new ModelValidation("ok", null, null, Map.of(), classes,
                    parseIdList(result.data().get("appliedMappingIds")), deferred);
        } catch (com.fasterxml.jackson.core.JacksonException | IllegalArgumentException e) {
            throw new IllegalStateException("schema-integration validate returned a malformed report", e);
        }
    }

    // ─── compile ──────────────────────────────────────────────────────────────

    /**
     * Full rebuild of the model into a DRAFT graph, wrapped in a REBUILD {@link IntegrationRun}
     * so the run + per-mapping application state are recorded (a later incremental run starts
     * from correct state). The returned map is the operator's, plus {@code integrationRunId}.
     */
    public Map<String, String> rebuildToDraft(TenantContext tenant, UUID projectId,
                                              @Nullable UUID actor) {
        return rebuildToDraft(tenant, projectId, actor, ProgressReporter.NOOP);
    }

    /**
     * {@link #rebuildToDraft(TenantContext, UUID, UUID)}, reporting its real phase boundaries —
     * re-verifying wrappers, integrating, profiling wrapper output — so a rebuild that takes
     * minutes says where it is instead of "waiting for the first stage…" (UI audit J4-F16).
     */
    public Map<String, String> rebuildToDraft(TenantContext tenant, UUID projectId,
                                              @Nullable UUID actor, ProgressReporter progress) {
        IntegrationModel model = repository.getOrCreate(tenant, projectId);
        // Read before the model is: an edit counted after this is one the draft may not hold, and
        // the promote compares against it to decide whether the rebuild mark may be cleared.
        long modelRebuildSeq = repository.modelRebuildSeq(tenant, model.id());
        // Both reads, and both BEFORE supersedeDraftRuns below — see
        // WrapperVerdicts.rejectStaleEditedWrappers' javadoc: superseding is destructive (it
        // retires an existing DRAFT the user could still promote and returns its mappings to
        // PENDING), so a compile that is about to be refused must not have run it.
        ModelBundle bundle = getBundle(tenant, projectId);
        requireDatasetsOfProject(tenant, projectId,
                bundle.sources().stream().map(ModelSource::datasetId).distinct().toList());
        verdicts.rejectStaleEditedWrappers(tenant, projectId, bundle.sources());

        // Any earlier draft this run displaces is abandoned; release its mapping records first
        // so they are re-evaluated rather than stranded as APPLIED against a dead version.
        repository.supersedeDraftRuns(tenant, model.id());

        // Re-verify verdicts (V41, V47) BEFORE building
        // the payload, so the stamp `applyWrapperOverrides` copies into the draft is the verdict
        // of THIS compile against the CURRENT snapshot — never the one persisted at save time
        // against bytes that may since have been refreshed away.
        progress.stage("re-verifying wrappers of " + bundle.sources().size() + " source class(es)");
        List<ModelSource> sources = verdicts.refreshWrapperVerdicts(tenant, projectId, bundle.sources());

        // sourceDatasetIds = all distinct enrolled datasets (N-ary).
        List<String> datasetIds = distinctDatasetIds(sources);

        // classWrappers from the REFRESHED sources, so each verdict is this compile's.
        var classWrappers = classWrappersJson(sources);

        Map<String, String> params = new LinkedHashMap<>();
        params.put("sourceDatasetIds", toJson(datasetIds));
        params.put("alignments", acceptedAlignmentsJson(bundle.mappings()).toString());
        params.put("classWrappers", classWrappers.toString());
        params.put("projectId", projectId.toString());
        params.put("modelId", model.id().toString());

        IntegrationRun run = repository.startRun(tenant, model.id(), IntegrationRunMode.REBUILD, null, null,
                modelRebuildSeq);
        return executeRun(tenant, model.id(), run, actor, "compile", params,
                "COMPILE_FAILED", "compile failed", progress,
                "integrating " + datasetIds.size() + " dataset(s) into a draft schema");
    }

    /**
     * Add exactly one new source on top of the model's promoted baseline, without re-reading
     * the historical sources. Rejects when a rebuild is required, when there is no promoted
     * baseline, or when the baseline is no longer the active graph.
     */
    public Map<String, String> incrementalIntegrateToDraft(TenantContext tenant, UUID projectId,
                                                           UUID datasetId, @Nullable UUID actor) {
        return incrementalIntegrateToDraft(tenant, projectId, datasetId, actor, ProgressReporter.NOOP);
    }

    /** {@link #incrementalIntegrateToDraft(TenantContext, UUID, UUID, UUID)}, reporting its phases. */
    public Map<String, String> incrementalIntegrateToDraft(TenantContext tenant, UUID projectId,
                                                           UUID datasetId, @Nullable UUID actor,
                                                           ProgressReporter progress) {
        IntegrationModel model = repository.getOrCreate(tenant, projectId);
        long modelRebuildSeq = repository.modelRebuildSeq(tenant, model.id());
        requireDatasetsOfProject(tenant, projectId, List.of(datasetId));
        if (model.rebuildRequired()) {
            throw new JobFailureException("REBUILD_REQUIRED",
                    "Integrated material changed; a full rebuild is required before incremental adds.");
        }
        IntegrationRun baseline = repository.latestPromotedRun(tenant, model.id())
                .orElseThrow(() -> new JobFailureException("NO_BASELINE",
                        "No promoted baseline; run a full rebuild and promote it first."));
        UUID baseVersionId = baseline.promotedVersionId();
        GraphVersion active = graphStore.currentVersion(tenant, projectId);
        if (baseVersionId == null || active == null || !active.id().equals(baseVersionId)) {
            throw new JobFailureException("STALE_INCREMENTAL_BASE",
                    "The model's baseline is no longer the active graph.");
        }

        // Reads, and before the destructive supersede below for the same reason as in
        // rebuildToDraft — see WrapperVerdicts.rejectStaleEditedWrappers' javadoc.
        ModelBundle bundle = getBundle(tenant, projectId);
        List<ModelSource> newSources = bundle.sources().stream()
                .filter(s -> s.datasetId().equals(datasetId)).toList();
        verdicts.rejectStaleEditedWrappers(tenant, projectId, newSources);

        // Any earlier draft this run displaces is abandoned (both branch off the same baseline);
        // release its mapping records before building the payload so they are re-sent.
        repository.supersedeDraftRuns(tenant, model.id());
        // classWrappers only for the new source.
        var classWrappers = classWrappersJson(newSources);

        Map<String, String> params = new LinkedHashMap<>();
        params.put("modelId", model.id().toString());
        params.put("projectId", projectId.toString());
        params.put("baseVersionId", baseVersionId.toString());
        params.put("newDatasetId", datasetId.toString());
        params.put("newMappings",
                acceptedAlignmentsJson(repository.acceptedPendingMappings(tenant, model.id())).toString());
        params.put("deferredMappings",
                acceptedAlignmentsJson(repository.acceptedDeferredMappings(tenant, model.id())).toString());
        params.put("classWrappers", classWrappers.toString());

        IntegrationRun run = repository.startRun(tenant, model.id(),
                IntegrationRunMode.INCREMENTAL, baseVersionId, datasetId, modelRebuildSeq);
        return executeRun(tenant, model.id(), run, actor, "incremental-integrate", params,
                "INCREMENTAL_FAILED", "incremental integration failed", progress,
                "integrating the new source onto the promoted baseline");
    }

    /**
     * Refuses a compile that would read a dataset of another project. A project's live schema
     * holds only its own datasets: a model row naming another project's dataset (written before
     * enrolment checked the project, or by a path that forgot to) would otherwise publish that
     * project's data into this one, where its members could query it.
     *
     * <p>Skipped only in a test wiring built without the repository port; the application always
     * has it.
     */
    private void requireDatasetsOfProject(TenantContext tenant, UUID projectId, Collection<UUID> datasetIds) {
        if (dataRepositories == null) {
            return;
        }
        for (UUID datasetId : datasetIds) {
            if (!projectId.equals(projectOf(tenant, datasetId))) {
                // The id the model already holds and no name: the dataset is not this project's.
                throw new JobFailureException("DATASET_OF_ANOTHER_PROJECT",
                        "Dataset " + datasetId + " is not a dataset of this project, and a compile reads only"
                                + " its own project's datasets. Remove it from the model and compile again.",
                        Map.of("datasetId", datasetId.toString()));
            }
        }
    }

    /**
     * Refuses enrolling, or suggesting alignments over, a dataset of another project, in the 404
     * of a dataset that does not exist. The routes check this too; here it holds for every caller,
     * so no path can put another project's classes into this project's model. Skipped only in a
     * test wiring built without the repository port.
     */
    private void requireDatasetOfProject(TenantContext tenant, UUID projectId, UUID datasetId) {
        if (dataRepositories != null && !projectId.equals(projectOf(tenant, datasetId))) {
            throw new ResourceNotFoundException("Dataset not found: " + datasetId);
        }
    }

    private @Nullable UUID projectOf(TenantContext tenant, UUID datasetId) {
        DataRepositoryRepository repositories = java.util.Objects.requireNonNull(dataRepositories);
        return datasetRepository.findById(tenant, datasetId)
                .flatMap(d -> repositories.findById(tenant, d.repositoryId()))
                .map(DataRepository::projectId)
                .orElse(null);
    }

    /**
     * What both compile paths do once their run is started: report {@code stage}, run the
     * operator, and on failure mark the run FAILED with the operator's code and message (the
     * mode's defaults when it gave none) before failing the job; otherwise record the draft and
     * its mapping applications and profile the draft's wrapper output. The returned map is the
     * operator's, plus {@code integrationRunId}.
     */
    /**
     * Fails the run with this code, or with the timeout when the deadline ended its job: a failure
     * that comes back after that is usually the interrupt itself, and asking the job first also
     * clears the interrupt, without which the write fails on the job's thread and the run stays
     * RUNNING until a restart.
     */
    private void failRun(TenantContext tenant, IntegrationRun run, ProgressReporter progress,
                         String code, String message) {
        try {
            progress.requireLive();
        } catch (JobFailureException ended) {
            repository.markRunFailed(tenant, run.id(), ended.errorCode(), ended.getMessage());
            throw ended;
        }
        repository.markRunFailed(tenant, run.id(), code, message);
    }

    private Map<String, String> executeRun(TenantContext tenant, UUID modelId, IntegrationRun run,
                                           @Nullable UUID actor, String operation,
                                           Map<String, String> params, String defaultCode,
                                           String defaultMessage, ProgressReporter progress,
                                           String stage) {
        Map<String, String> data;
        try {
            progress.stage(stage);
            OperatorRequest request = new OperatorRequest(tenant.value(), actor, operation, params);
            OperatorResult result = orchestrator.execute("schema-integration", request);
            if (!result.success()) {
                String code = result.errorCodeOr(defaultCode);
                String message = result.errorMessageOr(defaultMessage);
                failRun(tenant, run, progress, code, message);
                throw new JobFailureException(code, message, result.data());
            }
            data = result.data();
        } catch (JobFailureException e) {
            throw e;
        } catch (RuntimeException e) {
            failRun(tenant, run, progress, defaultCode, String.valueOf(e.getMessage()));
            throw e;
        }
        try {
            // A compile that comes back after its job was ended does not offer its draft.
            progress.requireLive();
        } catch (JobFailureException e) {
            repository.markRunFailed(tenant, run.id(), e.errorCode(), e.getMessage());
            throw e;
        }
        recordRunOutcome(tenant, modelId, run.id(), data);
        progress.stage("profiling wrapper output of the draft");
        profiler.afterCompile(tenant, actor, data.get("draftVersionId"));

        Map<String, String> out = new LinkedHashMap<>(data);
        out.put("integrationRunId", run.id().toString());
        return out;
    }

    /** Each enrolled dataset once, in enrolment order — the operator's {@code sourceDatasetIds}. */
    private static List<String> distinctDatasetIds(List<ModelSource> sources) {
        List<String> datasetIds = new ArrayList<>();
        for (ModelSource s : sources) {
            String id = s.datasetId().toString();
            if (!datasetIds.contains(id)) {
                datasetIds.add(id);
            }
        }
        return datasetIds;
    }

    /**
     * {@code classWrappers} = {classIri: {sql, expansionStatus}} for the sources that carry a
     * wrapper — the verdict rides alongside the sql it was computed for (see
     * {@code applyWrapperOverrides}).
     */
    private com.fasterxml.jackson.databind.node.ObjectNode classWrappersJson(Collection<ModelSource> sources) {
        var classWrappers = objectMapper.createObjectNode();
        for (ModelSource s : sources) {
            if (s.wrapperSql() != null && !s.wrapperSql().isBlank()) {
                classWrappers.set(s.classIri(), wrapperOverrideNode(s));
            }
        }
        return classWrappers;
    }

    /**
     * Model-aware promotion of a DRAFT run's draft version. Verifies the run belongs to the
     * project's model and is a DRAFT, promotes its draft, points the model's active run at it,
     * and clears {@code rebuild_required} after a successful full rebuild.
     *
     * <p>Runs under the organisation's {@link SchemaVersionLock}: the run checks, the
     * graph write and the row flip happen one promote or rollback at a time, so the loser of two
     * promotes of one draft finds it promoted and gets the 409 below.
     */
    public GraphVersion promoteRun(TenantContext tenant, UUID projectId, UUID runId, UUID actor) {
        return promoteRunWithOutcome(tenant, projectId, runId, actor).version();
    }

    /**
     * {@link #promoteRun}, also saying whether the model changed after the run read it: such a
     * promote leaves the model marked for a full rebuild, because the draft is not current.
     */
    public PromoteOutcome promoteRunWithOutcome(TenantContext tenant, UUID projectId, UUID runId,
                                                UUID actor) {
        return versionLock.call(tenant, () -> promoteRunLocked(tenant, projectId, runId, actor));
    }

    /** A promoted version, and whether model edits made after its run read the model are not in it. */
    public record PromoteOutcome(GraphVersion version, boolean laterModelChanges) {
    }

    /**
     * The conflict a promote of this version would meet, or empty when one would be accepted —
     * the caller's role aside, which the web layer checks. The version summary reports it so a
     * page offers Promote only where the server accepts it; {@link #promoteRunLocked} throws the
     * same answer, so the two cannot disagree.
     *
     * <p>A version an integration run produced is decided by its run, as its promote is; any other
     * version is promotable only while it is a draft, as the graph store decides.
     */
    public Optional<ConflictException> promoteRefusal(TenantContext tenant, GraphVersion version) {
        // Every status is looked up, HISTORICAL too: its promote goes through its run, and a
        // shortcut to "not a draft" gave the summary other words than the promote's.
        Optional<IntegrationRun> run = repository.findRunByDraftVersion(tenant, version.id());
        if (run.isPresent()) {
            return runRefusal(run.get());
        }
        return "DRAFT".equals(version.status())
                ? Optional.empty()
                : Optional.of(ConflictException.notADraft(version.versionNumber(), version.status()));
    }

    private static Optional<ConflictException> runRefusal(IntegrationRun run) {
        if (run.status() == IntegrationRunStatus.SUPERSEDED) {
            return Optional.of(new PromoteConflictException(PromoteConflictException.DRAFT_SUPERSEDED,
                    "This draft was superseded by a newer compile of the same integration model, "
                            + "which returned its alignments to pending. Promote the newest draft, "
                            + "or rebuild."));
        }
        if (run.status() != IntegrationRunStatus.DRAFT) {
            // A 409, not a 500: the common way here is a promote retried after the browser gave
            // up waiting while the first one landed (J4-F11). Reloading shows the current state.
            String why = switch (run.status()) {
                case PROMOTED -> "it was already promoted — an earlier attempt may have landed "
                        + "after the page stopped waiting";
                default -> "it is " + run.status();
            };
            return Optional.of(new ConflictException(ConflictException.NOT_A_DRAFT,
                    "This compile run cannot be promoted: " + why + ". Reload to see the current "
                            + "schema version."));
        }
        return Optional.empty();
    }

    private PromoteOutcome promoteRunLocked(TenantContext tenant, UUID projectId, UUID runId, UUID actor) {
        IntegrationModel model = repository.getOrCreate(tenant, projectId);
        // A run of another project's model is not found, as an unknown id is: findRun is scoped
        // to the organisation, and a second sentence would confirm the run exists elsewhere.
        IntegrationRun run = repository.findRun(tenant, runId)
                .filter(r -> r.modelId().equals(model.id()))
                .orElseThrow(() -> new ResourceNotFoundException("Run not found: " + runId));
        UUID draftVersionId = run.draftVersionId();
        Optional<ConflictException> refused = runRefusal(run);
        if (refused.isPresent()) {
            throw refused.get();
        }
        if (draftVersionId == null) {
            // A DRAFT run with no draft version is a state no writer produces; not the caller's to fix.
            throw new IllegalStateException("only a DRAFT run with a draft version can be promoted");
        }
        GraphVersion promoted;
        GraphVersion active = graphStore.currentVersion(tenant, projectId);
        if (active != null && active.id().equals(draftVersionId)) {
            // An earlier promote of this run flipped the rows and failed before the run's own
            // bookkeeping below. The schema is already live, so a retry finishes that bookkeeping;
            // refusing it as "not a draft" left the model without a baseline for good.
            promoted = active;
        } else {
            promoted = graphStore.promote(tenant, projectId, draftVersionId, new AuditedActor(actor));
        }
        repository.setActiveIntegrationRun(tenant, model.id(), runId);
        // The draft version's id survives promotion unchanged, so the application rows recorded
        // at draft time already point at the now-active version. A full rebuild re-establishes
        // the whole graph, so the rebuild mark is cleared, unless the model was edited after the
        // run read it: then the draft is behind the model and the mark is set instead.
        boolean laterModelChanges = run.mode() == IntegrationRunMode.REBUILD
                && repository.settleRebuildRequired(tenant, model.id(), run.modelRebuildSeq());
        // Every place a new ACTIVE version appears must stale-mark MATERIALIZED products, and
        // this — the path the frontend always uses for model runs — was the one of the three
        // promote paths that didn't (audit INTEGRATION_COMPILE-3): products stayed READY,
        // silently pinned to the superseded version.
        dataProducts.markStaleForVersionChange(tenant, projectId);
        // Last: the writes above are idempotent, so a failure in any of them leaves the run a
        // DRAFT whose version is ACTIVE, which the retry branch above finishes. Marked first, a
        // failure after it left a PROMOTED run the retry refused, with its bookkeeping undone.
        repository.markRunPromoted(tenant, runId, promoted.id());
        return new PromoteOutcome(promoted, laterModelChanges);
    }

    /**
     * The one promote path for a draft named only by its version id — the Schema versions page's
     * {@code POST /api/graph/promote/{id}} (audit J4-F2).
     *
     * <p>A draft an integration run produced is promoted through {@link #promoteRun}, so the run
     * becomes PROMOTED and the model gets its baseline. Before this, that page moved the graph
     * pointer and left the run in DRAFT: the model had no baseline, and the next "add without
     * re-reading the others" was refused NO_BASELINE. A draft no run produced is promoted as it
     * always was. The caller names the project of the version's row; a draft of another project
     * is not found.
     */
    public GraphVersion promoteDraftVersion(TenantContext tenant, UUID projectId, UUID draftVersionId,
                                           UUID actor) {
        return versionLock.call(tenant, () -> promoteDraftVersionLocked(tenant, projectId, draftVersionId, actor));
    }

    private GraphVersion promoteDraftVersionLocked(TenantContext tenant, UUID projectId, UUID draftVersionId,
                                                   UUID actor) {
        Optional<IntegrationRun> owner = repository.findRunByDraftVersion(tenant, draftVersionId);
        if (owner.isPresent()) {
            // promoteRun refuses a run of another project's model, so a draft is promoted only
            // into the live schema of the project that compiled it.
            return promoteRun(tenant, projectId, owner.get().id(), actor);
        }
        GraphVersion promoted = graphStore.promote(tenant, projectId, draftVersionId, new AuditedActor(actor));
        dataProducts.markStaleForVersionChange(tenant, projectId);
        return promoted;
    }

    /**
     * The ACCEPTED-mapping alignment payload the operator parses: the exact
     * {@code {mappingId, iriA, iriB, label, type}} shape, key order matching what
     * {@code AlignmentsView} serialises for a lossless round-trip.
     */
    private ArrayNode acceptedAlignmentsJson(List<ModelMapping> mappings) {
        ArrayNode alignments = objectMapper.createArrayNode();
        for (ModelMapping m : mappings) {
            if (!ModelMapping.ACCEPTED.equals(m.status())) {
                continue;
            }
            var node = objectMapper.createObjectNode();
            node.put("mappingId", m.id() == null ? null : m.id().toString());
            node.put("iriA", m.sourceIri());
            node.put("iriB", m.targetIri());
            node.put("label", m.label() == null ? "" : m.label());
            node.put("type", m.kind());
            alignments.add(node);
        }
        return alignments;
    }

    /** Move each run outcome's mappings to APPLIED/DEFERRED against the draft (= future active) version. */
    private void recordRunOutcome(TenantContext tenant, UUID modelId, UUID runId,
                                  Map<String, String> operatorData) {
        String draftVersionRaw = operatorData.get("draftVersionId");
        if (draftVersionRaw == null) {
            return;
        }
        repository.recordDraft(tenant, runId, UUID.fromString(draftVersionRaw));
        UUID versionId = UUID.fromString(draftVersionRaw);

        List<UUID> applied = parseIdList(operatorData.get("appliedMappingIds"));
        List<UUID> deferred = parseIdList(operatorData.get("deferredMappingIds"));
        for (UUID id : applied) {
            repository.upsertMappingApplicationPending(tenant, modelId, id);
        }
        if (!applied.isEmpty()) {
            repository.markMappingsApplied(tenant, runId, versionId, applied);
        }
        for (UUID id : deferred) {
            repository.upsertMappingApplicationPending(tenant, modelId, id);
        }
        // Each row keeps the compiler's own reason (J4-F8), grouped so one write covers every row
        // that waits for the same thing; a row the report gives no reason for keeps the old sentence.
        Map<UUID, String> reasons = deferralReasons(operatorData.get("unusedAlignments"));
        Map<String, List<UUID>> byReason = new LinkedHashMap<>();
        for (UUID id : deferred) {
            byReason.computeIfAbsent(reasons.getOrDefault(id, DEFAULT_DEFERRAL_REASON), r -> new ArrayList<>())
                    .add(id);
        }
        byReason.forEach((reason, ids) -> repository.markMappingsDeferred(tenant, runId, ids, reason));
    }

    /** What a deferred row says when the compile report named no reason for it. */
    static final String DEFAULT_DEFERRAL_REASON = "deferred by integration run";

    /**
     * The per-mapping reasons in the operator's {@code unusedAlignments} report — rows without a
     * mapping id (an untracked alignment) or a reason are skipped; a malformed report yields none,
     * which leaves every row on {@link #DEFAULT_DEFERRAL_REASON} rather than failing the compile.
     */
    private Map<UUID, String> deferralReasons(@Nullable String unusedJson) {
        Map<UUID, String> out = new LinkedHashMap<>();
        if (unusedJson == null || unusedJson.isBlank()) {
            return out;
        }
        try {
            for (JsonNode row : objectMapper.readTree(unusedJson)) {
                String id = row.path("mappingId").asText("");
                String reason = row.path("reason").asText("");
                if (!id.isBlank() && !reason.isBlank()) {
                    out.put(UUID.fromString(id), reason);
                }
            }
        } catch (com.fasterxml.jackson.core.JacksonException | IllegalArgumentException e) {
            log.warn("compile report's unusedAlignments could not be read; deferred rows keep the default reason", e);
        }
        return out;
    }

    private static List<UUID> parseIdList(@Nullable String csv) {
        List<UUID> out = new ArrayList<>();
        if (csv == null || csv.isBlank()) {
            return out;
        }
        for (String part : csv.split(",")) {
            String trimmed = part.trim();
            if (!trimmed.isEmpty()) {
                out.add(UUID.fromString(trimmed));
            }
        }
        return out;
    }

    /**
     * The dataset ids already represented in the active integrated graph.
     *
     * <p>The UI's mirror of the operator's {@code SOURCE_ALREADY_INTEGRATED} guard, which rejects
     * an incremental add whose source classes are already present in {@code G_I^old}. Read from
     * the graph itself: every source class carries {@code nx:provenance} (re-affirmed on each
     * integration) and {@code nx:datasetId} (stamped at bootstrap).
     *
     * <p>The query catalog is <strong>not</strong> a valid substitute — it lists only sources that
     * ended up beneath an integrated class, so a source integrated with no accepted alignment is
     * absent from it and the UI would offer it again, producing a doomed job.
     */
    private static List<UUID> integratedDatasetIds(Model active) {
        List<UUID> out = new ArrayList<>();
        for (String predicate : List.of(NxVocab.PROVENANCE, NxVocab.DATASET_ID)) {
            Property p = active.createProperty(predicate);
            for (Statement st : active.listStatements(
                    null, p, (org.apache.jena.rdf.model.RDFNode) null).toList()) {
                if (!st.getObject().isLiteral()) {
                    continue;
                }
                try {
                    UUID id = UUID.fromString(st.getString());
                    if (!out.contains(id)) {
                        out.add(id);
                    }
                } catch (IllegalArgumentException ignored) {
                    // Not a dataset uuid — skip rather than fail the whole bundle load.
                }
            }
        }
        return out;
    }

    /**
     * The integrated classes the ACTIVE schema serves — what the query engine's catalog is keyed
     * by, and therefore the only class IRIs an enforced constraint can still reach (V42).
     *
     * <p><b>{@code addConstraint} is the only caller</b> — {@code GET /model} needs this answer
     * <em>and</em> {@link #integratedDatasetIds}, and takes both from {@link #activeModelFacts}'s
     * single read instead (V49). Whoever adds a second caller should ask the same question: one
     * answer from this narrowed query, two or more from {@code activeModelFacts}.
     *
     * <p>Read from the graph rather than from {@code query-engine}'s {@code catalog} operation
     * because that operation builds and serialises a full per-class payload (row counts, column
     * maps, join and object properties) to answer a set-membership question.
     * {@link IntegrationLinks#servedIntegratedClasses} walks QUERY 1's own join, so the answer is
     * the catalog's own rule rather than a looser approximation of it.
     *
     * <p>An empty set means the active schema serves nothing at all — never compiled, never
     * promoted, or rolled back to empty. That is <em>not</em> the same as "every constraint is
     * orphaned", and the payload treats it accordingly.
     *
     * <p>The CONSTRUCT is narrowed to the four predicates {@link
     * IntegrationLinks#servedIntegratedClasses} actually reads rather than pulling the whole graph,
     * which is what makes it the cheaper choice for a caller that wants only this. Keep the list in
     * step with what that method walks: {@code nx:wrapperSql} to find the wrappered source classes,
     * both {@code subClassOf} spellings to climb to their integrated class, and {@code rdf:type}
     * for the {@code nx:IntegratedResource} test.
     */
    public Set<String> activeIntegratedClassIris(TenantContext tenant, UUID projectId) {
        return IntegrationLinks.servedIntegratedClasses(graphStore.query(tenant, activeClassQuery(projectId)));
    }

    /**
     * Both active-graph answers {@code GET /model} needs, from <b>one</b> read of the graph.
     *
     * <p><b>Why this exists — V49.</b> V42 added {@link #activeIntegratedClassIris} to that
     * endpoint beside the pre-existing {@link #integratedDatasetIds}, and each opened its own
     * Fuseki round trip, so a page-load endpoint went from one graph query to two. Measured on the
     * e2e stack that cost tens of milliseconds per call — enough that the second of the two model
     * loads a dataset-open fires landed <em>after</em> the wrapper editor had been typed into
     * instead of before, and the editor's seed effect then overwrote the typed SQL. The frontend's
     * unconditional re-seed is the defect and is fixed where it lives; this is the other half:
     * the endpoint should never have paid for two reads of the same graph to begin with.
     *
     * <p>The narrowed {@link #activeClassQuery} still earns its place for
     * {@code addConstraint}, which wants only this answer and would otherwise pull the whole
     * graph for it. Here the full graph is already being read for the dataset ids, and
     * {@link IntegrationLinks#servedIntegratedClasses} consults only the four predicates that
     * query selects — extra triples are never looked at — so the two spellings cannot disagree.
     */
    public ActiveModelFacts activeModelFacts(TenantContext tenant, UUID projectId) {
        Model active = graphs.activeSchemaGraph(tenant, projectId);
        return new ActiveModelFacts(integratedDatasetIds(active),
                IntegrationLinks.servedIntegratedClasses(active));
    }

    /** @see #activeModelFacts */
    public record ActiveModelFacts(List<UUID> integratedDatasetIds, Set<String> activeClassIris) {}

    /**
     * Package-private so a test can run it against a real Jena dataset. Every other graph query in
     * this service is a whole-graph CONSTRUCT built in one place ({@link SchemaGraphReader}), and
     * this one is not for a specific reason: the test graph stores ({@code FakeGraphStore},
     * {@code InMemoryGraphStore}) resolve a query by pattern-matching its graph URI and never
     * execute the SPARQL, so a syntax error or a missing predicate in a shaped CONSTRUCT like this
     * one would pass every test and fail only against Fuseki.
     */
    static String activeClassQuery(UUID projectId) {
        return """
            PREFIX rdf:  <http://www.w3.org/1999/02/22-rdf-syntax-ns#>
            PREFIX rdfs: <http://www.w3.org/2000/01/rdf-schema#>
            PREFIX nx:   <%s>
            CONSTRUCT { ?s ?p ?o }
            WHERE { GRAPH <%s> {
              ?s ?p ?o .
              FILTER (?p IN (nx:wrapperSql, nx:subClassOf, rdfs:subClassOf, rdf:type))
            } }
            """.formatted(NxVocab.NS, SchemaGraphs.active(projectId));
    }

    // ─── helpers ──────────────────────────────────────────────────────────────

    private String toJson(Object value) {
        try {
            return objectMapper.writeValueAsString(value);
        } catch (com.fasterxml.jackson.core.JacksonException ex) {
            throw new IllegalStateException("failed to serialise compile parameters", ex);
        }
    }

    /**
     * One {@code classWrappers} entry value: {@code {sql, expansionStatus}} — the shape
     * {@code SchemaIntegrationOperator.parseClassWrappers} reads into a {@code WrapperOverride}.
     * {@code expansionStatus} rides through as-is, {@code null} and all: a source never verified
     * carries no stamp into the compiled graph (see {@code applyWrapperOverrides}).
     */
    private com.fasterxml.jackson.databind.node.ObjectNode wrapperOverrideNode(ModelSource s) {
        var node = objectMapper.createObjectNode();
        node.put("sql", s.wrapperSql());
        node.put("expansionStatus", s.expansionStatus());
        return node;
    }

    // ─── Phase 3B: compiled wrapper facts (profiled by WrapperOutputProfiler) ──

    /** One compiled source class's wrapper fact, read straight from a compiled schema graph. */
    record CompiledWrapperFact(String classIri, String wrapperSql, String datasetIdRaw,
                               @Nullable String expansionStatus) {}

    /**
     * Every source class in {@code draft} carrying {@code nx:wrapperSql} — the same per-class
     * facts {@code MappingCatalogOperator}'s QUERY 1 reads, narrowed to just what profiling and
     * discovery need (no property/join traversal: this only decides which classes to visit).
     * {@code datasetId} resolves the same way QUERY 1's does: {@code nx:datasetId} first,
     * {@code nx:provenance} as the pre-that fallback — a class with neither is skipped, not
     * defaulted, since there is no dataset to resolve a snapshot from.
     */
    static List<CompiledWrapperFact> readCompiledWrapperFacts(Model draft) {
        Property wrapperSqlProp = draft.createProperty(NxVocab.WRAPPER_SQL);
        Property datasetIdProp = draft.createProperty(NxVocab.DATASET_ID);
        Property provenanceProp = draft.createProperty(NxVocab.PROVENANCE);
        Property expansionProp = draft.createProperty(NxVocab.WRAPPER_EXPANSION);

        List<CompiledWrapperFact> facts = new ArrayList<>();
        for (Statement st : draft.listStatements(null, wrapperSqlProp, (RDFNode) null).toList()) {
            if (!st.getSubject().isURIResource() || !st.getObject().isLiteral()) {
                continue;
            }
            Resource srcClass = st.getSubject();
            String wrapperSql = st.getString();

            String datasetIdRaw = literalValue(srcClass, datasetIdProp);
            if (datasetIdRaw == null) {
                datasetIdRaw = literalValue(srcClass, provenanceProp);
            }
            if (datasetIdRaw == null) {
                continue;
            }

            facts.add(new CompiledWrapperFact(
                    srcClass.getURI(), wrapperSql, datasetIdRaw, literalValue(srcClass, expansionProp)));
        }
        return facts;
    }

    private static @Nullable String literalValue(Resource subject, Property property) {
        Statement st = subject.getProperty(property);
        return st != null && st.getObject().isLiteral() ? st.getString() : null;
    }

    // ─── Phase 3B (Task 5): DC discovery candidates ────────────────────────────

    /** The {@code limit} every discover request carries — see where it is put on the params map. */
    private static final int DISCOVERY_ROW_LIMIT = 10_000;

    /**
     * Run LIMA denial-constraint discovery (the {@code constraint-discovery} operator, {@code
     * discover} operation) over one source class's wrapper output, translate the result into the
     * class's local-name authoring convention, screen and de-duplicate it, and persist survivors
     * as unenforced, {@code DISCOVERED}-origin {@link ModelConstraint} rows.
     *
     * <p><b>A candidate is display-only evidence, not an enforceable filter</b> (V43): it
     * is listed beside hand-authored constraints for a human to read, but {@link
     * #setConstraintEnforced} refuses to enforce a {@code DISCOVERED} row — see that method for why
     * a single-row instantiation of an inter-tuple constraint cannot be spliced into a {@code WHERE}.
     * A reviewer who agrees with a candidate authors the equivalent single-row constraint by hand.
     *
     * <p>Reads the <em>active</em> promoted graph ({@link #readCompiledWrapperFacts} applied to
     * it), not a draft: unlike Task 3's compile-tail profiling, discovery is a user-triggered,
     * on-demand action over a class that is presumably already live, not a step inside compile.
     *
     * <p>{@code classIri} accepts <b>either namespace</b>, because its two real callers disagree:
     * {@link #setWrapper}/{@code WrapperVerdicts.verifyWrapper} (and every earlier test here) use
     * the SOURCE class IRI, but the constraints tab's "Discover constraints" button — its only
     * production caller — sends {@code selCls.iri}, which the catalog payload populates from {@code
     * MappingCatalog.IntegratedClass.iri} ({@code QueryEngineOperator}'s class listing exposes
     * only that, never a source class IRI). The two namespaces are disjoint by construction
     * (see below), so a filter that only matched the source IRI made the UI's own button a
     * guaranteed, silent zero-candidate no-op: every call resolved no fact, warned, and returned
     * a success summary of {@code 0/0/0} — "discovery complete" with nothing, every time. A fact
     * now matches on {@link #readCompiledWrapperFacts}'s own (always-source) {@code classIri}
     * OR on that source class's {@link #resolveIntegratedClass} equalling the parameter, over
     * every fact for the given {@code datasetId}. One integrated class can be fed by more than
     * one source class (even within one dataset, in principle), so every match is discovered
     * over and folded into one summary, not just the first.
     *
     * <p><b>The persisted constraint's {@code classIri} is the INTEGRATED class, resolved from
     * {@code classIri} — never the source class IRI itself.</b> {@code QueryEngineOperator
     * .enforcedByClass} only ever forwards a constraint into DDL when its {@code classIri} is a
     * key of {@code MappingCatalog.classes()}, which is keyed by integrated-class IRIs
     * ({@code IntegrationVocab.INTEGRATION_NS}) — a namespace disjoint by construction from
     * source-class IRIs ({@code BootstrapEngine.SOURCE_NS}). A constraint persisted under the
     * source class IRI would never be enforceable and would never appear in the per-class
     * constraints UI, silently. See {@link #resolveIntegratedClass}.
     *
     * <p><b>Column identifiers in the persisted expression are the INTEGRATED properties'
     * local names, not the wrapper's own bootstrap-time property names.</b> When a source
     * property is aligned, {@code MappingCatalog.SourceView.columnMap()} keys on the integrated
     * property (QUERY 1's {@code targetProp = COALESCE(?ip, ?srcProp)}), and that is exactly the
     * vocabulary {@code MappingCatalog.IntegratedClass.globalColumns} and {@code DuckDbExecutor}'s
     * {@code localToGlobal} build the constraint-rewrite table from — so an expression naming a
     * source property's own (pre-alignment) local name either rewrites to nothing (a bare
     * identifier the {@code int_} view has no column for — broken DDL at enforce time) or, worse,
     * happens to match a
     * different property's local name (a silent wrong-column collision). See
     * {@link #wrapperOutputLocalNames}/{@link #resolveTargetProperty}.
     *
     * <p>Every early return degrades to a zero-candidate summary, logged WARN when it reflects an
     * actual problem (no wrapperSql found, a forbidden construct, no snapshot, the operator
     * failing) — mirroring {@link WrapperOutputProfiler}'s "never break the caller" discipline,
     * even though this caller is a foreground request rather than a swallowed compile-tail step:
     * a user re-running discovery on an unpromising class should see "0 discovered", not a 500.
     *
     * <p>An EXPANDED class is skipped exactly like {@link WrapperOutputProfiler} skips one for
     * profiling: its wrapper is already a verified relational rewrite of the raw snapshot, but
     * LIMA has no equivalent of Volcano's "derive through the operators" for denial constraints —
     * it can only sample an actual materialized table — so v1 does not attempt a different
     * (raw-snapshot, differently-namespaced) discovery for it rather than resolve a subject this
     * method cannot yet translate correctly. Recorded as a concern, not solved here.
     *
     * @return {@code {discovered, screened, persisted, pairOnly, summary}} — the job substrate's
     *         result shape; see {@link #discoverySummary} for what each count means and why
     *         {@code pairOnly} is not folded into {@code screened} (V43) — plus
     *         {@code degraded}/{@code reason} when a matched class could not be discovered over at
     *         all (audit CONSTRAINT_DISCOVERY-12).
     */
    public Map<String, String> discoverConstraints(TenantContext tenant, UUID projectId,
                                                    UUID datasetId, String classIri) {
        IntegrationModel model = repository.getOrCreate(tenant, projectId);

        Model active = graphs.activeSchemaGraph(tenant, projectId);

        // classIri may be the SOURCE class IRI (setWrapper/verifyWrapper's convention) or the
        // INTEGRATED class IRI (the constraints tab's actual, only production caller — see the
        // method javadoc). Both are checked; a string can only ever satisfy one, since the two
        // namespaces are disjoint by construction, so this never double-counts one fact.
        List<CompiledWrapperFact> matches = readCompiledWrapperFacts(active).stream()
                .filter(f -> datasetId.toString().equals(f.datasetIdRaw()))
                .filter(f -> classIri.equals(f.classIri())
                        || classIri.equals(resolveIntegratedClass(active, f.classIri())))
                .toList();

        if (matches.isEmpty()) {
            log.warn("Constraint discovery requested for class '{}' (dataset '{}') but no wrapperSql"
                    + " was found in the active schema", classIri, datasetId);
            return discoverySummary(0, 0, 0, 0);
        }

        Dataset dataset = datasetRepository.findById(tenant, datasetId).orElse(null);
        if (dataset == null || dataset.snapshotId() == null) {
            log.warn("Skipping constraint discovery for class '{}': dataset '{}' has no recorded snapshot",
                    classIri, datasetId);
            return discoverySummary(0, 0, 0, 0);
        }

        int discovered = 0;
        int screened = 0;
        int persisted = 0;
        int pairOnly = 0;
        // A zero-candidate summary from an outage and one from a class that genuinely has no
        // constraints were byte-identical, so the UI toasted "discovery complete" either way
        // (audit CONSTRAINT_DISCOVERY-12). Every path that swallows a failure below records why
        // here; the first reason is enough for a toast and keeps the summary a flat string map.
        // Orthogonal to `pairOnly`, which is not a failure at all — see discoverySummary.
        String degradedReason = null;
        for (CompiledWrapperFact fact : matches) {
            // Resolved from the MATCHED FACT's own (always-source) classIri, never from the
            // parameter: the parameter might already be the integrated IRI, and persistence must
            // always land on the integrated class regardless of which namespace the caller used.
            String integratedClassIri = resolveIntegratedClass(active, fact.classIri());
            if (integratedClassIri == null) {
                log.warn("Constraint discovery requested for class '{}' (dataset '{}') but it is not"
                        + " subClassOf any integrated class in the active schema — a candidate"
                        + " persisted under the source class IRI would be unenforceable and"
                        + " invisible to the constraints UI, so nothing is persisted",
                        fact.classIri(), datasetId);
                continue;
            }
            if (ModelSource.EXPANDED.equals(fact.expansionStatus())) {
                continue;
            }

            String forbidden = WrapperSqlValidator.findForbiddenConstruct(fact.wrapperSql());
            if (forbidden != null) {
                log.warn("Skipping constraint discovery for class '{}' (dataset '{}'): {}",
                        fact.classIri(), datasetId, forbidden);
                continue;
            }

            Map<String, String> params = new LinkedHashMap<>();
            params.put("datasetId", datasetId.toString());
            params.put("wrapperSql", fact.wrapperSql());
            params.put("classIri", fact.classIri());
            // Uncapped, LIMA materializes every wrapper-output row in the JVM heap and its sampler
            // is quadratic in that count — an OOM on a large source, not a slow discovery (audit
            // CONSTRAINT_DISCOVERY-3). Sampling more than this buys nothing a reviewer would act on.
            params.put("limit", String.valueOf(DISCOVERY_ROW_LIMIT));

            OperatorRequest request = new OperatorRequest(tenant.value(), null, "discover", params);
            OperatorResult result = orchestrator.execute("constraint-discovery", request);
            if (!result.success()) {
                String reason = result.errorMessageOr(result.errorCode());
                log.warn("Constraint discovery failed for class '{}' (dataset '{}'): {}",
                        fact.classIri(), datasetId, reason);
                if (degradedReason == null) {
                    degradedReason = reason;
                }
                continue;
            }
            // The operator's own "I could not run" verdict (its wrapper path returns success +
            // constraints:[] rather than failing its caller — see discoverOverWrapperOutput).
            if ("true".equals(result.data().get("degraded")) && degradedReason == null) {
                degradedReason = result.data().getOrDefault("reason", "discovery could not complete");
            }

            List<String> raw = parseConstraintsJson(result.data().get("constraints"));
            Map<String, String> iriToLocal = wrapperOutputLocalNames(fact.wrapperSql(), active);
            discovered += raw.size();

            // Re-read fresh per fact (not carried across the loop): when two matched facts share
            // one integrated class, the second fact's dedup must see the first fact's own
            // just-persisted rows, which a set built once before the loop never would.
            Set<String> seen = new LinkedHashSet<>();
            for (ModelConstraint existing : repository.load(tenant, projectId).constraints()) {
                if (integratedClassIri.equals(existing.classIri())) {
                    seen.add(existing.expression());
                }
            }

            for (String limaExpression : raw) {
                String translated = translateLimaExpression(limaExpression, iriToLocal);
                if (translated == null) {
                    screened++;
                    log.warn("Dropped a discovered constraint candidate for class '{}': could not"
                            + " translate into the local-name authoring convention — {}",
                            fact.classIri(), limaExpression);
                    continue;
                }
                // The safety screen validate-constraint applies, without its EXPLAIN half: that
                // needs a DuckDB connection per candidate, and a run can produce many. It judges
                // SAFETY only, never meaning. Meaning is defended twice over, by two mechanisms
                // designed apart and both kept: rejectSelfComparisonCandidate below refuses to
                // PERSIST a candidate that cannot filter a row (V43), and setConstraintEnforced
                // refuses to ENFORCE any DISCOVERED row at all (audit CONSTRAINT_DISCOVERY-1) — the
                // load-bearing one, since it holds for every candidate, including the shapes the
                // first is deliberately loose about.
                String guard = WrapperSqlValidator.rejectUnsafeConstraintExpression(translated);
                if (guard != null) {
                    screened++;
                    log.warn("Dropped a discovered constraint candidate for class '{}': {} ({})",
                            fact.classIri(), guard, translated);
                    continue;
                }
                // V43 — the last screen before persistence, and the only one that is about
                // MEANING rather than safety. A candidate that cannot filter a row must never
                // reach the review list: the enforce checkbox next to it is a promise the row
                // cannot keep. Counted separately from `screened` because it is not a defect in
                // the candidate — it is the tuple-pair/single-row mismatch, and the number is
                // what lets the summary say so honestly instead of reporting an empty success.
                String pairOnlyReason = rejectSelfComparisonCandidate(translated);
                if (pairOnlyReason != null) {
                    pairOnly++;
                    log.info("Discovered candidate for class '{}' is not expressible as a row"
                            + " constraint: {} ({})", fact.classIri(), pairOnlyReason, translated);
                    continue;
                }
                if (!seen.add(translated)) {
                    continue; // duplicate of an existing (or already-persisted-this-run) expression
                }
                ModelConstraint candidate = new ModelConstraint(
                        UUID.randomUUID(), tenant.uuid(), model.id(),
                        integratedClassIri, translated, false, Instant.now(), ModelConstraint.DISCOVERED);
                repository.addConstraint(tenant, candidate);
                persisted++;
            }
        }

        return discoverySummary(discovered, screened, persisted, pairOnly, degradedReason);
    }

    /** An early return that never ran discovery at all: no counts, and no failure to report. */
    private static Map<String, String> discoverySummary(int discovered, int screened,
                                                        int persisted, int pairOnly) {
        return discoverySummary(discovered, screened, persisted, pairOnly, null);
    }

    /**
     * The job substrate's result shape, plus V43's honest account of an empty run and the audit's
     * honest account of a failed one. The two are orthogonal and both are needed: a run can find
     * nothing because there was nothing to find, because everything it found was cross-tuple, or
     * because it never got to look.
     *
     * <p>{@code pairOnly} counts candidates LIMA really did find and this service refused to
     * persist because they are cross-tuple statements with no single-row meaning
     * ({@link #rejectSelfComparisonCandidate}). It is separate from {@code screened} — which
     * counts candidates dropped for a problem (untranslatable, or caught by the injection screen)
     * — because "we found nothing" and "we found things that this product cannot yet express as a
     * row constraint" are different facts, and reporting the second as the first is the empty
     * success V43 exists to stop.
     *
     * <p>{@code degraded}/{@code reason} are present <b>only</b> when something actually failed —
     * their absence is what lets a caller trust a zero as a real zero (audit
     * CONSTRAINT_DISCOVERY-12), so nothing here writes {@code degraded=false}.
     *
     * <p>{@code summary} is the sentence a UI shows verbatim. It is built here, once, rather than
     * left to each caller to phrase: the honest wording is the deliverable, not a presentation
     * detail.
     */
    private static Map<String, String> discoverySummary(int discovered, int screened, int persisted,
                                                        int pairOnly, @Nullable String degradedReason) {
        Map<String, String> summary = new LinkedHashMap<>();
        summary.put("discovered", String.valueOf(discovered));
        summary.put("screened", String.valueOf(screened));
        summary.put("persisted", String.valueOf(persisted));
        summary.put("pairOnly", String.valueOf(pairOnly));
        summary.put("summary", discoveryMessage(persisted, pairOnly, discovered, degradedReason));
        if (degradedReason != null) {
            summary.put("degraded", "true");
            summary.put("reason", degradedReason);
        }
        return summary;
    }

    /** The one sentence {@link #discoverySummary} publishes. See its javadoc for why it lives here. */
    private static String discoveryMessage(int persisted, int pairOnly, int discovered,
                                           @Nullable String degradedReason) {
        // A degraded run outranks every count below: whatever the numbers say, they are a floor,
        // not an answer, and a sentence that reports them as an answer is the empty success both
        // V43 and audit CONSTRAINT_DISCOVERY-12 exist to stop.
        if (degradedReason != null) {
            return "Discovery could not complete — " + degradedReason
                    + ". Any counts below are partial.";
        }
        if (persisted > 0) {
            return persisted + (persisted == 1 ? " candidate" : " candidates")
                    + " ready to review below.";
        }
        if (pairOnly > 0) {
            return "Discovery found " + pairOnly + (pairOnly == 1 ? " dependency" : " dependencies")
                    + " that hold between PAIRS of rows, but none of them can be expressed as a"
                    + " constraint on a single row yet, so nothing was added. Support for"
                    + " row-pair constraints is future work.";
        }
        if (discovered > 0) {
            return "Discovery found " + discovered
                    + (discovered == 1 ? " candidate" : " candidates")
                    + ", but none could be used — see the server log for why.";
        }
        return "Discovery found no candidates for this class.";
    }

    /**
     * Every {@code AS "<iri>"} alias a wrapper's SELECT list carries — a source-property IRI, the
     * exact text LIMA sees as a CSV column header — mapped to the LOCAL NAME a human authors
     * against for that same property: the INTEGRATED-property IRI's local name when the source
     * property is aligned, the source property's own local name otherwise.
     *
     * <p>Mirrors {@code MappingCatalogOperator}'s QUERY 1 {@code targetProp = COALESCE(?ip,
     * ?srcProp)} exactly (via {@link #resolveTargetProperty}) — that {@code targetProp} is what
     * {@code MappingCatalog.SourceView.columnMap()} keys on, what {@code MappingCatalog
     * .IntegratedClass.globalColumns}/{@code DuckDbExecutor.localToGlobal} build the authoring
     * vocabulary from, and what the {@code int_} view's own columns are named by
     * ({@code DuckDbExecutor}'s projection emits
     * {@code srcCol AS "<targetProp>"}). Using the source property's own local name instead — this
     * method's first version did — silently disagreed with that vocabulary for every ALIGNED
     * property: the rewrite either leaves the wrong bare identifier untouched (a column that does
     * not exist in the {@code int_} view — broken DDL) or, worse, coincidentally matches a
     * different property's local name (a wrong-column collision), for every discovered constraint
     * over an aligned property, silently.
     *
     * <p>Skips any IRI whose resolved local name is not a bare SQL identifier ({@code Names
     * .localName} keeps a property's raw fragment, dots and dashes included, since it never
     * sanitizes beyond stripping the namespace). Such a property cannot be referenced in the
     * local-name authoring convention at all —
     * {@link edu.upc.dtak.aran.core.util.ConstraintRewriter}'s own tokenizer only recognises
     * letters/digits/underscore as identifier characters — which is a pre-existing
     * limitation a hand-authored constraint runs into identically, not a regression this mapping
     * introduces. Excluding the entry here means a candidate mentioning that column is left with
     * an untranslated IRI, which {@link #translateLimaExpression} then rejects as an incomplete
     * translation rather than emitting SQL that could never be re-pointed to the property it names.
     */
    private static final Pattern WRAPPER_ALIAS = Pattern.compile("AS\\s+\"((?:[^\"]|\"\")*)\"",
            Pattern.CASE_INSENSITIVE);

    private static Map<String, String> wrapperOutputLocalNames(String wrapperSql, Model active) {
        Map<String, String> map = new LinkedHashMap<>();
        Matcher m = WRAPPER_ALIAS.matcher(wrapperSql);
        while (m.find()) {
            String srcPropIri = m.group(1).replace("\"\"", "\"");
            String targetPropIri = resolveTargetProperty(active, srcPropIri);
            String local = Names.localName(targetPropIri);
            if (local.matches("[A-Za-z_][A-Za-z0-9_]*")) {
                map.put(srcPropIri, local);
            }
        }
        return map;
    }

    /**
     * The one integrated class {@code srcClassIri} belongs to. Delegates to {@link
     * IntegrationLinks#resolveIntegratedClass} (Phase 4B Task 3 extracted this method's original
     * body there so the harvested-foreign-key mapping could reuse the identical
     * subClassOf/IntegratedResource walk rather than carrying a second copy) — see that class's
     * javadoc for the full resolution contract.
     *
     * <p>A source class carrying {@code nx:wrapperSql} that reaches this method by way of {@link
     * #readCompiledWrapperFacts} is, in a correctly-compiled schema, always subClassOf exactly one
     * such class, so {@code null} here means the active schema does not (yet) integrate this class
     * — compiled but never promoted, a stale caller, or a genuine graph inconsistency.
     */
    private static @Nullable String resolveIntegratedClass(Model active, String srcClassIri) {
        return IntegrationLinks.resolveIntegratedClass(active, srcClassIri);
    }

    /**
     * {@code COALESCE(?ip, ?srcProp)} — QUERY 1's exact rule for a source property's target
     * property. Delegates to {@link IntegrationLinks#resolveTargetProperty}; see that class's
     * javadoc — extracted from this method's original body (Phase 4B Task 3) for reuse by the
     * harvested-foreign-key column mapping.
     */
    private static String resolveTargetProperty(Model active, String srcPropIri) {
        return IntegrationLinks.resolveTargetProperty(active, srcPropIri);
    }

    /**
     * Translate one LIMA-discovered denial-constraint string from wrapper-output-column namespace
     * (its terms are the exact {@code AS "<iri>"} aliases the wrapper's CSV export carried — source
     * property IRIs in production) and LIMA's own predicate syntax into the class's local-name SQL
     * authoring convention — the same one {@link edu.upc.dtak.aran.core.util.ConstraintRewriter}
     * expects to invert and {@link WrapperSqlValidator#rejectUnsafeConstraintExpression} screens.
     *
     * <p>LIMA's shape is fixed and simple ({@code edu.upc.data.schema.Predicate}/{@code Scheduler
     * .populatePredicates}, constraint-discovery module): always exactly {@code "!(" + terms joined
     * by " & " + ")"}, each term {@code "<colX> <OP> <colY>"} with {@code OP} one of {@code
     * EQ,NE,GT,LT,GE,LE}. That lets this be a handful of literal substitutions rather than a parser
     * — the same proportionate choice
     * {@link edu.upc.dtak.aran.core.util.ConstraintRewriter#rewriteToIriColumns} makes for the
     * inverse direction ("a small hand-tokeniser (no SQL parser) — v1 constraints are simple
     * boolean predicates").
     *
     * <p><b>The result is the constraint instantiated at {@code t1 = t2}, and that is a real loss,
     * not a formatting detail</b> (V43). LIMA quantifies over a pair of distinct tuples but
     * {@code Predicate.toString} renders no {@code t1}/{@code t2} — {@code Schema.buildColumnPairs}
     * only ever pairs a column with itself — so there is no tuple identity in the input for this to
     * preserve. As a ROW filter the output is therefore decided by its operators alone: constant
     * TRUE or FALSE on non-NULL rows, and NULL (hence moved from the {@code int_} view to the
     * {@code q_} quarantine) on any NULL-bearing row. That is why {@link #setConstraintEnforced}
     * refuses to enforce what this produces; it is fit to display as evidence, and nothing more.
     *
     * <p>Every column IRI is substituted (longest first, so one IRI can never be swallowed as a
     * substring of another that starts the same way) before the operator words, though the two
     * passes cannot collide: a property's local name would have to literally spell one of the six
     * two-letter operator codes for that to matter, and even then only if it also happened to sit
     * where the grammar puts an operator — the risk is real only in theory.
     *
     * @return the translated SQL predicate, or {@code null} if the expression still contains an
     *         IRI this class's wrapper does not declare (a lookup gap or a non-identifier-safe
     *         local name — see {@link #wrapperOutputLocalNames}) or an operator word this method
     *         does not know, so nothing was silently emitted half-translated.
     */
    private static @Nullable String translateLimaExpression(String limaExpression, Map<String, String> iriToLocal) {
        String expr = limaExpression.trim();
        if (expr.startsWith("!(") && expr.endsWith(")")) {
            expr = "NOT (" + expr.substring(2);
        }

        List<String> iris = new ArrayList<>(iriToLocal.keySet());
        iris.sort(Comparator.comparingInt(String::length).reversed());
        for (String iri : iris) {
            expr = expr.replace(iri, iriToLocal.get(iri));
        }

        expr = expr.replace(" & ", " AND ")
                .replace(" EQ ", " = ")
                .replace(" NE ", " <> ")
                .replace(" GE ", " >= ")
                .replace(" LE ", " <= ")
                .replace(" GT ", " > ")
                .replace(" LT ", " < ");

        if (expr.contains("://") || expr.matches("(?s).*\\b(EQ|NE|GT|LT|GE|LE)\\b.*")) {
            return null; // an IRI or operator token this method could not map — incomplete, drop it
        }
        return expr;
    }

    /**
     * <b>V43.</b> Reject a translated candidate whose every term compares a column with
     * <em>itself</em> — a predicate that cannot filter a single row, whatever the data says.
     *
     * <p><b>The mismatch, in one line: LIMA states its constraints over a PAIR of rows, a
     * {@link ModelConstraint} is a predicate over ONE row, and the translation has no tuple
     * identity to preserve because the string never carried one.</b> {@code Schema
     * .buildColumnPairs} (constraint-discovery) builds only SELF pairs — {@code ColumnPair(col,
     * col)} — and {@code CSVDataset.sample} draws pairs of DISTINCT tuples, which is what makes
     * "no two rows agree on A while differing on B" meaningful. {@code Predicate.toString} then
     * renders {@code x.name + " " + op + " " + y.name} with no t1/t2 anywhere, so an FD arrives
     * here as {@code !(colA EQ colA & colB NE colB)} and {@link #translateLimaExpression} — a
     * literal substitution, correctly — turns it into {@code NOT (colA = colA AND colB <> colB)}.
     *
     * <p>On one row each such term is decided by its operator alone: {@code =}/{@code >=}/{@code <=}
     * are TRUE and {@code <>}/{@code >}/{@code <} are FALSE, so the conjunction is constant and so
     * is its negation. Instantiating a denial constraint at t1 = t2 is a sound <em>weakening</em>,
     * so no wrong row was ever produced — but the review-and-accept affordance led nowhere: a user
     * who read a candidate, agreed with it and enforced it got no filtering, no plan change and no
     * warning.
     *
     * <p><b>And it is not even reliably harmless — it is worse than "vacuous".</b> Under SQL's
     * three-valued logic {@code NOT (a = a AND b <> b)} is TRUE for every row <em>except</em> one
     * where {@code b} — the column of the {@code <>} term — IS NULL. {@code b <> b} is then
     * UNKNOWN, and {@code X AND UNKNOWN} is UNKNOWN whatever {@code a} is (so {@code a}'s own
     * nullity is irrelevant: the row leaves the class whenever {@code b} is NULL), and the
     * negation of UNKNOWN is UNKNOWN.
     *
     * <p>{@code DuckDbExecutor.buildDdl} filters {@code int_} with {@code WHERE (c)} and fills
     * {@code q_} with {@code WHERE (c) IS NOT TRUE}, so such a row is quarantined. An enforced
     * "tautology" therefore moves every row with a NULL in the {@code <>} column out of the class,
     * while it reads as a rule that keeps everything. That is the half of V43 that makes never
     * persisting these the right call rather than a tidiness preference.
     *
     * <p><b>This is deliberately NOT total, and that is load-bearing.</b> It rejects only what it
     * can prove trivial: every recognised term must have textually identical operands. A term
     * comparing two <em>different</em> columns ({@code a = b}), a term against a literal, or a term
     * whose shape this does not recognise all make the candidate survive — because such a candidate
     * IS a real row predicate. No such candidate exists today ({@code buildColumnPairs} cannot
     * produce one), so the observable outcome is that discovery persists nothing; the filter is
     * written for the tuple-aware storage that is deferred, not against it, and
     * {@code IntegrationModelServiceDiscoverConstraintsTest} pins the non-totality directly.
     *
     * @return a reason to record, or {@code null} when the candidate is a genuine row predicate
     */
    static @Nullable String rejectSelfComparisonCandidate(String expression) {
        String body = expression.trim();
        if (body.startsWith("NOT (") && body.endsWith(")")) {
            body = body.substring("NOT (".length(), body.length() - 1);
        }
        String[] terms = body.split(" AND ");
        for (String term : terms) {
            Matcher m = COMPARISON_TERM.matcher(term.trim());
            if (!m.matches() || !m.group(1).equals(m.group(3))) {
                // Either a real comparison between two different operands, or a shape this cannot
                // read. Both mean "not provably trivial", and the candidate stands.
                return null;
            }
        }
        return "every term compares a column with itself, so it is constant on a single row"
                + " — LIMA states this over a PAIR of rows and a constraint is a predicate over"
                + " one (V43)";
    }

    /**
     * One {@code <operand> <op> <operand>} term of a translated candidate. The operand pattern is
     * deliberately loose (any run of non-space, non-operator characters) because the only question
     * asked of it is whether the two sides are the same text — see
     * {@link #rejectSelfComparisonCandidate}, which treats anything this does not match as a
     * candidate to keep.
     */
    private static final Pattern COMPARISON_TERM =
            Pattern.compile("([^\\s<>=!]+)\\s*(=|<>|>=|<=|>|<)\\s*([^\\s<>=!]+)");

    /**
     * {@code constraint-discovery}'s {@code discover} result carries {@code constraints} as a
     * JSON-encoded array *string* (not a nested JSON array) — mirrors {@code suggest}'s own
     * {@code candidates} parsing above, tree-walked rather than bound to a generic type for the
     * same reason: {@code readTree} is what this file already does and already catches.
     */
    private List<String> parseConstraintsJson(@Nullable String json) {
        if (json == null || json.isBlank()) {
            return List.of();
        }
        List<String> out = new ArrayList<>();
        try {
            com.fasterxml.jackson.databind.JsonNode arr = objectMapper.readTree(json);
            for (com.fasterxml.jackson.databind.JsonNode n : arr) {
                String text = n.asText(null);
                if (text != null) {
                    out.add(text);
                }
            }
        } catch (com.fasterxml.jackson.core.JacksonException ex) {
            log.warn("Constraint discovery returned a constraints payload this service could not parse: {}",
                    json, ex);
        }
        return out;
    }
}
