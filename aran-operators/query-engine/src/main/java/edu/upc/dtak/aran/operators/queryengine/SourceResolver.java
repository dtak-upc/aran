package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.domain.BuildProvenance;
import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.NxVocab;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.SchemaGraphs;
import edu.upc.dtak.aran.core.domain.WrapperSqlValidator;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import edu.upc.dtak.aran.core.util.Names;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Property;
import org.apache.jena.rdf.model.ResIterator;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.rdf.model.ResourceFactory;
import org.apache.jena.rdf.model.Statement;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/**
 * Where each dataset a query reads is bound: the read expression for its lake snapshot or its live
 * source, the connection setup that read needs, what each binding actually was, and the
 * directories the query's connection may touch. Built by {@link QueryEngineOperator} from its own
 * collaborators; every path over the snapshot view stack resolves through here.
 */
@NullMarked
final class SourceResolver {

    private static final Logger log = LoggerFactory.getLogger(SourceResolver.class);

    private final GraphStore graphStore;
    private final DatasetAccess datasetAccess;
    private final SnapshotCache snapshotCache;
    private final LakeClient lake;
    /** Gap 2: fetches an Iceberg table's fresh metadata location at query time; null in a build
     * without the iceberg adapter on the classpath (a federated Iceberg read then fails loudly). */
    private final @Nullable IcebergCatalogClient icebergCatalog;
    private final WrapperOutputCache wrapperOutputCache;
    private final OutboundAddressGuard addressGuard;

    SourceResolver(GraphStore graphStore, DatasetAccess datasetAccess, SnapshotCache snapshotCache,
                   LakeClient lake, @Nullable IcebergCatalogClient icebergCatalog,
                   WrapperOutputCache wrapperOutputCache, OutboundAddressGuard addressGuard) {
        this.graphStore = graphStore;
        this.datasetAccess = datasetAccess;
        this.snapshotCache = snapshotCache;
        this.lake = lake;
        this.icebergCatalog = icebergCatalog;
        this.wrapperOutputCache = wrapperOutputCache;
        this.addressGuard = addressGuard;
    }

    /**
     * A snapshot resolver plus the connection setup it accrues (the executor runs it before the
     * query). Its downloads land in the caller's {@link QueryWorkspace}, which owns their cleanup.
     * {@code connectionSetup} carries secrets, so this record is never logged —
     * {@link ConnectionSetup} redacts its own {@code toString}, which is what keeps this record's
     * default {@code toString} safe.
     */
    record ResolutionContext(DuckDbExecutor.SnapshotResolver resolver,
                             ConnectionSetup connectionSetup,
                             Map<String, Snapshot> snapshots,
                             Map<String, LeafRead> reads) {}

    /**
     * How the resolver actually bound one dataset — what it DID, as opposed to what it was told
     * (UI Tier D6 follow-up, UD2.B1). The resolver fails open on purpose (a forced snapshot leaf
     * whose lake download fails reads live; a live scan that cannot be built reads the pinned copy),
     * so the access the plan was annotated with and the access the executor took can differ, and a
     * build's provenance has to say the second.
     *
     * @param access     {@code LIVE} or {@code COPY} ({@link BuildProvenance#LIVE}/{@link BuildProvenance#COPY})
     * @param snapshotId for a copy, the lake snapshot whose rows were read
     * @param note       why this is not the read the placement decision chose, when it is not; written
     *                   for a page, so it carries no exception text
     */
    record LeafRead(String access, @Nullable String snapshotId, @Nullable String note) {}

    /** {@link LeafRead#note()}: placement chose a lake copy and it could not be served. */
    static final String COPY_UNREADABLE =
            "the lake copy placement chose could not be read; this is what was read instead";
    /** {@link LeafRead#note()}: the source is read live by rule, but no live read could be built for it. */
    static final String LIVE_UNAVAILABLE =
            "no live read could be built for this source; the copy the active schema pinned was read instead";

    /**
     * The snapshot resolver shared by {@code run}/{@code run-oql} and
     * {@code materialize-oql}: federated Postgres/MySQL datasets resolve to attached-catalog
     * table names (their secret and {@code ATTACH} registered on the connection setup);
     * everything else downloads its lake snapshot into {@code workDir} — the caller's
     * {@link QueryWorkspace}, which deletes it — and reads it with the format-appropriate function.
     */
    ResolutionContext snapshotResolver(TenantContext tenant, UUID projectId, UUID tenantUuid, Path workDir) {
        return snapshotResolver(tenant, projectId, tenantUuid, Map.of(), workDir);
    }

    /**
     * The read expression for one lake snapshot — cache first (immutable, content-addressed, so
     * a hit is always valid), lake download on a miss. One helper for the two callers that must
     * not drift: the default graph-pinned path and the placement-forced row-snapshot path. A
     * download lands in the query's own {@code workDir} — the only part of the working area its
     * lockdown allowlists, and deleted with it ({@link QueryWorkspace}).
     */
    private String snapshotReadExpression(UUID tenantUuid, String ds, String snapshotId,
                                          String format, Path workDir) {
        java.util.Optional<Path> cached = snapshotCache.get(tenantUuid, snapshotId, format,
                QueryWorkspace.leasesFor(workDir));
        if (cached.isPresent()) {
            // Cache-owned, in the tenant's cache directory: never deleted with the workspace.
            return SnapshotFormats.readParquet(cached.get());
        }
        try {
            Path tmp = Files.createTempFile(workDir,
                    "aran-snap-" + Names.sqlName(ds) + "-", SnapshotFormats.fileSuffixFor(format));
            lake.downloadSnapshotTo(tenantUuid, snapshotId, tmp);
            return SnapshotFormats.readExpression(format, tmp.toAbsolutePath().toString());
        } catch (Exception e) {
            throw new RuntimeException("Failed to materialise snapshot for dataset " + ds, e);
        }
    }

    /**
     * As above, honoring a per-query placement override: {@code accessOverrides} maps datasetId →
     * {@code AccessMode} name chosen by {@link DatasetAccess#decidePlacement} from the optimized
     * plan. Only dual-access datasets ever appear in it (the candidate builder guarantees both
     * paths exist), and an absent entry keeps the {@code SourceAccess} default — so every
     * pre-placement caller that passes the empty map behaves exactly as before.
     */
    ResolutionContext snapshotResolver(TenantContext tenant, UUID projectId, UUID tenantUuid,
                                       Map<String, String> accessOverrides, Path workDir) {
        Map<String, Snapshot> snapshots = snapshotMap(tenant, projectId);
        ConnectionSetup connectionSetup = new ConnectionSetup();
        Map<String, String> readExprCache = new HashMap<>();
        // What each dataset was actually bound to, written as the resolver binds it (UD2.B1): the
        // fail-open branches below can leave a leaf reading something other than what placement or
        // the SourceAccess default chose, and only this knows. Read by the build's provenance.
        Map<String, LeafRead> reads = new java.util.concurrent.ConcurrentHashMap<>();

        DuckDbExecutor.SnapshotResolver resolver = datasetId -> readExprCache.computeIfAbsent(datasetId, ds -> {
            // The repository lookup can hit the DB; keep it in the try and fall back to the
            // materialized path on a transient failure. The federation DECISION and the scan/read
            // build are pure, so they sit outside — a misconfigured federated source must fail
            // loudly, not silently degrade to a snapshot download that then reports "no snapshot".
            Dataset dataset = null;
            DataRepository repo = null;
            try {
                dataset = datasetAccess.datasetRow(tenant, ds).orElse(null);
                if (dataset != null) {
                    repo = datasetAccess.repositoryOf(tenant, dataset);
                }
            } catch (Exception e) {
                log.warn("Failed to check federation config for dataset {}", ds, e);
            }
            // Physical-placement override (decidePlacement, from the optimized plan). A forced
            // MATERIALIZED serves the DATASET ROW's snapshot — the maintained copy the legality
            // gate actually measured — never the active graph's pinned one, which only moves at
            // promote and whose age the gate knows nothing about. Gating one artifact while
            // serving another would make the staleness bound a fiction. Fail-open: if the row copy cannot be served (lake
            // outage, missing id), fall through to the SourceAccess default below rather than
            // failing a query the live path would have answered. A forced FEDERATED needs no
            // branch — for every dual-access candidate the SourceAccess default IS live.
            String forced = dataset == null ? null : accessOverrides.get(ds);
            // Set when the read that follows is not the one placement chose, so the build's record
            // says what was read and why — never the intention.
            String note = null;
            if ("MATERIALIZED".equals(forced)) {
                note = COPY_UNREADABLE;
            }
            if ("MATERIALIZED".equals(forced) && DatasetAccess.hasLakeCopy(dataset)) {
                try {
                    // Format from the graph only when it names the SAME artifact; otherwise
                    // PARQUET — the only format the relational import/refresh extract tail
                    // writes, and the only shape that can be a dual-access candidate.
                    Snapshot graphSnap = snapshots.get(ds);
                    String fmt = graphSnap != null
                            && dataset.snapshotId().equals(graphSnap.snapshotId())
                            ? graphSnap.format() : "PARQUET";
                    String expression = snapshotReadExpression(tenantUuid, ds, dataset.snapshotId(), fmt,
                            workDir);
                    reads.put(ds, new LeafRead(BuildProvenance.COPY, dataset.snapshotId(), null));
                    return expression;
                } catch (Exception e) {
                    log.warn("Forced snapshot leaf failed for dataset {} — falling back to the"
                            + " default access mode", ds, e);
                }
            }
            // Per-dataset access: an object-storage dataset that has been copied into the lake
            // (snapshotId set on its row) is served MATERIALIZED from that copy; one that has not is
            // read live over httpfs (FEDERATED). dataset.snapshotId() is only touched when dataset is
            // non-null, and only object storage consults it — relational keys off its federated flag.
            edu.upc.dtak.aran.core.source.AccessMode mode =
                    dataset == null ? null : DatasetAccess.accessMode(dataset, repo);
            if (dataset != null && mode == edu.upc.dtak.aran.core.source.AccessMode.FEDERATED) {
                // Registration accepts a host that does not resolve yet, so the stored target is
                // screened again here, before any binding dials it: a name given a link-local or
                // private record later, or pointed at one of Aran's own services, fails the query
                // with the guard's message instead of being attached or read.
                if (repo != null) {
                    addressGuard.checkRepository(repo);
                }
                if (repo instanceof RelationalDatabaseRepository rel) {
                    // Shared with the schema-drift probe. Two copies of this would let the probe
                    // connect somewhere subtly different from where queries go, and then report
                    // "no drift" forever — see FederatedScanExpression. An attached MySQL
                    // catalog's secret and ATTACH ride on connectionSetup, like the S3 secrets
                    // below: the expression names the attached table and carries no credential.
                    edu.upc.dtak.aran.core.source.FederatedScan scan =
                            edu.upc.dtak.aran.core.domain.drift.FederatedScanExpression
                                    .forRepository(rel, dataset.name());
                    if (scan != null) {
                        connectionSetup.addAttachedCatalog(scan);
                        reads.put(ds, new LeafRead(BuildProvenance.LIVE, null, note));
                        return scan.expression();
                    }
                } else if (repo instanceof ObjectStorageRepository os) {
                    // Read the object live over httpfs: a read_parquet('s3://bucket/key') scan
                    // (path only, no credential) plus a CREATE SECRET registered on the connection
                    // via connectionSetup — never in the returned expression, plan, or DDL.
                    String expression = objectStorageReadExpression(os, ds, snapshots.get(ds), connectionSetup);
                    reads.put(ds, new LeafRead(BuildProvenance.LIVE, null, note));
                    return expression;
                } else if (repo instanceof IcebergRestRepository iceberg) {
                    // Read the table live via iceberg_scan on the metadata location the catalog
                    // reports NOW — re-fetched per query, never cached from bootstrap, because
                    // every commit to an Iceberg table moves it. Credentials travel like object
                    // storage's: on the connection, never in the expression.
                    String expression = icebergReadExpression(iceberg, ds, snapshots.get(ds), connectionSetup);
                    reads.put(ds, new LeafRead(BuildProvenance.LIVE, null, note));
                    return expression;
                }
                // A source the access rule calls live but no live read could be built for: the
                // pinned copy below is what answers, and the record must not call it live.
                note = note != null ? note : LIVE_UNAVAILABLE;
            }

            Snapshot snap = snapshots.get(ds);
            if (snap == null) {
                throw new IllegalStateException("No snapshot recorded for dataset " + ds
                        + " in the active schema graph");
            }
            String expression = snapshotReadExpression(tenantUuid, ds, snap.snapshotId(), snap.format(),
                    workDir);
            reads.put(ds, new LeafRead(BuildProvenance.COPY, snap.snapshotId(), note));
            return expression;
        });
        return new ResolutionContext(resolver, connectionSetup, snapshots, reads);
    }

    /**
     * The {@link WrapperOutputCache} participation map for this catalog — one
     * {@code WrapperOutputCache.Spec} per wrapper view that may be served from (and filled into)
     * the cache, keyed by the {@code w_} view name {@code buildDdl} will emit.
     *
     * <p>Skipped here, so the executor never even considers them: EXPANDED classes (the planner
     * reads their {@code src_} directly), classes whose dataset has no snapshot in the active
     * graph (nothing content-addressed to key on — the federated case, which the executor
     * additionally re-checks against the resolver's own read expression), and the identity
     * wrapper with no join keys to sort by (a byte-for-byte duplicate of what {@link
     * SnapshotCache} already holds), and a wrapper that reads the clock or a random source
     * ({@link #readsClockOrChance}): the key is the snapshot and the wrapper text, so it is right
     * only for a wrapper that is a function of its snapshot. Static and package-private so the
     * skip rules are testable without an operator.
     */
    static Map<String, WrapperOutputCache.Spec> wrapperCacheSpecs(
            UUID tenantUuid, MappingCatalog cat, Map<String, Snapshot> snapshots) {
        return wrapperCacheSpecs(tenantUuid, cat, snapshots, Map.of());
    }

    /**
     * As above, excluding any dataset under a placement override: a forced-MATERIALIZED leaf
     * serves the dataset ROW's snapshot while this spec's key names the graph-pinned one, so a
     * fill would file the row copy's rows under the wrong content address — cache poisoning, not
     * merely a miss. (A forced-FEDERATED leaf the executor's own federated re-check would skip
     * anyway; excluding both is one rule instead of two.)
     */
    static Map<String, WrapperOutputCache.Spec> wrapperCacheSpecs(
            UUID tenantUuid, MappingCatalog cat, Map<String, Snapshot> snapshots,
            Map<String, String> accessOverrides) {
        Map<String, WrapperOutputCache.Spec> specs = new LinkedHashMap<>();
        for (MappingCatalog.IntegratedClass cls : cat.classes().values()) {
            for (MappingCatalog.SourceView sv : cls.sources()) {
                if (sv.isExpanded()
                        || accessOverrides.containsKey(sv.datasetId())
                        || readsClockOrChance(sv.wrapperSql())) {
                    continue;
                }
                Snapshot snap = snapshots.get(sv.datasetId());
                if (snap == null || snap.snapshotId() == null || snap.snapshotId().isBlank()) {
                    continue;
                }
                List<String> sortColumns = wrapperSortColumns(cat, cls, sv);
                if (sortColumns.isEmpty() && "select * from ${snapshot}"
                        .equalsIgnoreCase(sv.wrapperSql().trim())) {
                    continue;
                }
                String wView = ViewNames.wrapperView(sv.datasetId(), cls.iri());
                specs.put(wView, new WrapperOutputCache.Spec(sv.datasetId(),
                        WrapperOutputCache.key(tenantUuid, snap.snapshotId(),
                                sv.wrapperSql(), sortColumns),
                        sortColumns));
            }
        }
        return specs;
    }

    /**
     * DuckDB's functions whose result is not a function of their arguments: the clock, random
     * numbers and ids, sequences, and the session's own ids. Taken from {@code duckdb_functions()}
     * where {@code stability} is not {@code CONSISTENT}, less those that cannot change a row
     * ({@code error}, {@code sleep_ms}, {@code write_log}, {@code stats}) or name only the
     * catalogue, plus the clock's macros ({@code ago}, the {@code pg_} start times), the local-time
     * functions, which that view lists as consistent, and {@code age}, whose one-argument form
     * reads today's date.
     */
    static final Set<String> VOLATILE_FUNCTIONS = Set.of(
            "current_date", "current_time", "current_timestamp", "localtime", "localtimestamp",
            "current_localtime", "current_localtimestamp", "now", "today", "get_current_time",
            "get_current_timestamp", "transaction_timestamp", "age", "ago", "pg_conf_load_time",
            "pg_postmaster_start_time", "random", "setseed", "uuid", "uuidv4", "uuidv7",
            "gen_random_uuid", "nextval", "currval", "current_query", "current_query_id",
            "current_connection_id", "current_transaction_id", "txid_current");

    /** The five a query calls without brackets: {@code current_date}, not {@code current_date()}. */
    private static final Set<String> BARE_VOLATILE_CALLS = Set.of(
            "current_date", "current_time", "current_timestamp", "localtime", "localtimestamp");

    /**
     * Whether a wrapper's rows can change while its snapshot does not. Such a wrapper is served
     * live every time instead of from the cache, which would hand back the rows of the day it was
     * filled ("the last 30 days" as of then) until the entry was evicted. It is not refused.
     */
    static boolean readsClockOrChance(String wrapperSql) {
        return WrapperSqlValidator.calledNames(wrapperSql, BARE_VOLATILE_CALLS).stream()
                .anyMatch(VOLATILE_FUNCTIONS::contains);
    }

    /**
     * The wrapper-output columns to physically sort a class's cached output by: the source columns
     * behind every accepted join this class participates in ({@code JoinProperty}'s key properties
     * resolved through the class's own {@code columnMap}), in catalog order, deduplicated, capped
     * at three — beyond the leading columns, extra sort keys stop improving zone-map pruning and
     * only slow the fill.
     */
    static List<String> wrapperSortColumns(MappingCatalog cat, MappingCatalog.IntegratedClass cls,
                                           MappingCatalog.SourceView sv) {
        List<String> columns = new ArrayList<>();
        for (MappingCatalog.JoinProperty jp : cat.joinProperties()) {
            String keyProperty = cls.iri().equals(jp.leftClass()) ? jp.leftCol()
                    : cls.iri().equals(jp.rightClass()) ? jp.rightCol() : null;
            if (keyProperty == null) {
                continue;
            }
            String sourceColumn = sv.columnMap().get(keyProperty);
            if (sourceColumn != null && !columns.contains(sourceColumn)) {
                columns.add(sourceColumn);
                if (columns.size() == 3) {
                    break;
                }
            }
        }
        return columns;
    }

    /**
     * The DuckDB read expression for a federated object-storage dataset —
     * {@code read_parquet('s3://bucket/key')} or the CSV/JSON reader — and, as a side effect, the
     * {@code CREATE SECRET} that authenticates it registered on {@code connectionSetup}.
     *
     * <p>The credentials are deliberately NOT in the schema graph: the object key ({@code nx:iterator})
     * and format ({@code nx:format}) are, and this rebuilds the secret from the repository via
     * {@link edu.upc.dtak.aran.core.source.DuckDbS3Config}. The secret is scoped to the bucket and
     * named after the repository, so a query joining two object stores gets one secret each and the
     * same store referenced twice de-duplicates. The returned expression carries only the bucket
     * URL — the secret never enters it, nor any plan or DDL string built from it.
     */
    private String objectStorageReadExpression(ObjectStorageRepository repo, String datasetId,
                                               @Nullable Snapshot snap, ConnectionSetup connectionSetup) {
        String objectKey = snap == null ? "" : snap.iterator();
        if (objectKey == null || objectKey.isBlank()) {
            throw new IllegalStateException("Federated object-storage dataset " + datasetId
                    + " has no object key (nx:iterator) in the active schema graph");
        }
        String s3Url = "s3://" + repo.bucketName() + "/" + objectKey;
        // Per-repository secret name (unique, so distinct repos never collide) scoped to the bucket
        // (so DuckDB routes each s3:// read to the right credentials on a multi-store join).
        String secretName = "aran_s3_" + repo.id().toString().replace('-', '_');
        connectionSetup.addObjectStorageSecret(
                edu.upc.dtak.aran.core.source.DuckDbS3Config.from(repo),
                secretName, "s3://" + repo.bucketName());
        connectionSetup.addReadPrefixes(List.of("s3://" + repo.bucketName() + "/"));
        String fmt = snap == null ? "PARQUET" : snap.format();
        return SnapshotFormats.readExpression(fmt, s3Url);
    }

    /**
     * The DuckDB read expression for a federated Iceberg dataset — {@code iceberg_scan('<metadata
     * location>')} — and, as a side effect, the data-plane {@code CREATE SECRET} registered on
     * {@code connectionSetup} when the location is an {@code s3://} one.
     *
     * <p>The metadata location is fetched from the REST catalog <em>at query time</em>: an Iceberg
     * commit replaces the location, so a location recorded at bootstrap would silently serve stale
     * data forever. The graph carries only the table identifier ({@code nx:iterator}) — the same
     * value {@code IcebergConnector} wrote — and the catalog answers with where the table is now.
     * For an {@code s3://} location the catalog token authenticates only that HTTP call; for an
     * http(s) one {@code IcebergScanExpression.needsBearer} binds it as a DuckDB HTTP secret.
     */
    private String icebergReadExpression(IcebergRestRepository repo, String datasetId,
                                         @Nullable Snapshot snap, ConnectionSetup connectionSetup) {
        String tableIdentifier = snap == null ? "" : snap.iterator();
        if (tableIdentifier == null || tableIdentifier.isBlank()) {
            throw new IllegalStateException("Federated Iceberg dataset " + datasetId
                    + " has no table identifier (nx:iterator) in the active schema graph");
        }
        if (icebergCatalog == null) {
            throw new IllegalStateException("Federated Iceberg dataset " + datasetId
                    + " cannot be read: this build has no Iceberg catalog client on its classpath");
        }
        IcebergCatalogClient.IcebergTable table = icebergCatalog.loadTable(repo, tableIdentifier);
        addressGuard.checkIcebergTable(tableIdentifier, table);
        String metadataLocation = table.metadataLocation();
        connectionSetup.addReadPrefixes(
                edu.upc.dtak.aran.core.source.IcebergScanExpression.readPrefixes(table));
        connectionSetup.addIcebergTable(tableIdentifier, metadataLocation);
        String scope = edu.upc.dtak.aran.core.source.IcebergScanExpression.s3Scope(metadataLocation);
        if (scope != null) {
            // Same per-repository naming and bucket scoping as the object-storage branch, so a
            // query joining an Iceberg table and an S3 object routes each read to its own secret.
            String secretName = "aran_ice_" + repo.id().toString().replace('-', '_');
            connectionSetup.addObjectStorageSecret(
                    edu.upc.dtak.aran.core.source.DuckDbS3Config.from(repo), secretName, scope);
        } else if (edu.upc.dtak.aran.core.source.IcebergScanExpression
                .needsBearer(metadataLocation, repo.token())) {
            String secretName = "aran_ice_http_" + repo.id().toString().replace('-', '_');
            connectionSetup.addHttpBearerSecret(repo.token(), secretName,
                    edu.upc.dtak.aran.core.source.IcebergScanExpression.httpScope(metadataLocation));
        }
        return edu.upc.dtak.aran.core.source.IcebergScanExpression
                .forMetadataLocation(metadataLocation);
    }

    /**
     * Every directory a query legitimately reads or writes — its own {@link QueryWorkspace}
     * ({@code workDir}: the snapshots the resolver downloads, the file the materialiser
     * {@code COPY}s to) and its tenant's directories in the two caches.
     *
     * <p>Handed to {@link DuckDbExecutor#restrictFilesystemTo}, which turns it into the only
     * filesystem the connection can see. Anything missing from here shows up as
     * {@code Permission Error: … file system operations are disabled by configuration} rather
     * than as a wrong answer, so the failure mode is loud.
     *
     * <p>Nothing shared is on it. Allowlisting a cache's root, or the whole working area, made the
     * lockdown a boundary between a query and the host but not between queries or tenants: a
     * statement that slipped the SQL screen could read — or glob — every tenant's cached snapshots
     * and wrapper outputs, and every other running query's downloads and pending results.
     */
    // Package-private so QueryFileRootsTest can pin the allowlist directly.
    List<Path> queryFileRoots(UUID tenantUuid, Path workDir) {
        List<Path> roots = new ArrayList<>();
        roots.add(workDir);
        snapshotCache.tenantRoot(tenantUuid).ifPresent(roots::add);
        // The wrapper-output cache is filled and read after the lockdown, so its directory must
        // be visible to the confined connection.
        wrapperOutputCache.tenantRoot(tenantUuid).ifPresent(roots::add);
        return roots;
    }

    /**
     * The snapshot id the project's live graph pins for each of these datasets — the artifact the
     * resolver's default path reads for a snapshot-served leaf. A dataset the graph pins nothing
     * for is absent, never guessed. One graph read, and only when there is a leaf to look up.
     */
    Map<String, String> pinnedSnapshots(TenantContext tenant, UUID projectId, List<String> datasetIds) {
        Map<String, String> out = new LinkedHashMap<>();
        if (datasetIds.isEmpty()) {
            return out;
        }
        Map<String, Snapshot> pins = snapshotMap(tenant, projectId);
        for (String id : datasetIds) {
            Snapshot pin = pins.get(id);
            if (pin != null) {
                out.put(id, pin.snapshotId());
            }
        }
        return out;
    }

    /**
     * Per-dataset (snapshotId, format, iterator) recorded on the source classes, read from the
     * project's live G_I. The iterator is the object key for a federated object-storage source (what
     * {@code ObjectStorageBootstrap} put in {@code nx:iterator}); it is OPTIONAL because file and
     * relational sources use it differently or not at all in the resolver.
     */
    Map<String, Snapshot> snapshotMap(TenantContext tenant, UUID projectId) {
        Model model = graphStore.query(tenant, """
                PREFIX nx: <%s>
                CONSTRUCT { ?c nx:datasetId ?d ; nx:snapshotId ?s ; nx:format ?f ; nx:iterator ?it }
                WHERE { GRAPH <%s> { ?c nx:datasetId ?d ; nx:snapshotId ?s ; nx:format ?f .
                                     OPTIONAL { ?c nx:iterator ?it } } }
                """.formatted(NxVocab.NS, SchemaGraphs.active(projectId)));

        Property datasetId = ResourceFactory.createProperty(NxVocab.DATASET_ID);
        Property snapshotId = ResourceFactory.createProperty(NxVocab.NS + "snapshotId");
        Property format = ResourceFactory.createProperty(NxVocab.NS + "format");
        Property iterator = ResourceFactory.createProperty(NxVocab.NS + "iterator");

        Map<String, Snapshot> out = new HashMap<>();
        ResIterator subjects = model.listSubjectsWithProperty(datasetId);
        while (subjects.hasNext()) {
            Resource c = subjects.nextResource();
            Statement d = c.getProperty(datasetId);
            Statement s = c.getProperty(snapshotId);
            Statement f = c.getProperty(format);
            Statement it = c.getProperty(iterator);
            if (d == null || s == null) continue;
            String ds = d.getObject().isLiteral() ? d.getString() : d.getObject().toString();
            String snap = s.getObject().isLiteral() ? s.getString() : s.getObject().toString();
            String fmt = f != null && f.getObject().isLiteral() ? f.getString() : "JSON";
            String iter = it != null && it.getObject().isLiteral() ? it.getString() : "";
            out.putIfAbsent(ds, new Snapshot(snap, fmt, iter));
        }
        return out;
    }

    // Package-private (not private) so wrapperCacheSpecs' skip rules are testable in-package.
    record Snapshot(String snapshotId, String format, String iterator) {}
}
