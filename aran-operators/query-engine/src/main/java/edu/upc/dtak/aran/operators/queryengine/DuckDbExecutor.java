package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.source.FederatedScan;
import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.util.ConstraintRewriter;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import edu.upc.dtak.aran.core.util.Names;
import edu.upc.dtak.aran.operators.queryengine.plan.XsdTypes;
import org.apache.calcite.sql.type.SqlTypeName;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.ResultSetMetaData;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.Duration;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Optional;
import java.util.Set;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.stream.Collectors;

@NullMarked
public final class DuckDbExecutor implements AutoCloseable {

    private static final org.slf4j.Logger log =
            org.slf4j.LoggerFactory.getLogger(DuckDbExecutor.class);

    public interface SnapshotResolver {
        /**
         * Resolves a dataset ID to a DuckDB read function call, e.g. read_json_auto('path')
         */
        String resolveReadExpression(String datasetId);
    }

    public record QueryResult(List<String> headers, List<List<Object>> rows) {}

    /** Beyond this, a JSON number cannot survive a JavaScript {@code Number} round-trip. */
    private static final long JS_MAX_SAFE_INTEGER = 9007199254740991L; // 2^53 - 1

    /**
     * Converts a JDBC value into something that survives JSON with its type intact.
     *
     * <p>Every value used to go through {@code toString()}, so an INTEGER column arrived at the
     * browser as {@code "42"}. Nothing downstream could tell a number from text: the workbench
     * sorted numeric columns lexicographically ({@code "100" < "20" < "9"}), could not
     * right-align them, and any charting would have had to re-parse strings that were numbers
     * three layers earlier.
     *
     * <p>Types are preserved only where JSON can represent them <em>without loss</em>:
     * <ul>
     *   <li>{@code Integer}/{@code Short}/{@code Byte}, {@code Boolean}, {@code String} pass through.</li>
     *   <li>{@code Long} passes through only within JavaScript's safe-integer range; a larger
     *       BIGINT becomes a string, because {@code JSON.parse} would silently round it.</li>
     *   <li>{@code Double}/{@code Float} pass through unless NaN or infinite, which are not
     *       legal JSON numbers.</li>
     *   <li>{@code BigInteger} (HUGEINT) takes the same range test as {@code Long}: a value JSON
     *       can hold exactly passes through as a number, a larger one is stringified. HUGEINT
     *       used to be stringified unconditionally on the grounds that it "routinely exceeds
     *       double precision" — true of the type's range, false of the values actually seen.
     *       Two things made that costly: DuckDB types {@code SUM} over integers as HUGEINT, so
     *       every aggregate left here as text, and 1.5 began inferring HUGEINT for the small
     *       integers 1.3 called BIGINT ({@code read_json_auto} on {@code {"h_index": 5}}), which
     *       extended it to whole columns. The workbench's own comparator coerces numeric strings,
     *       so its result table still sorted correctly — but every other consumer of
     *       {@code /api/query} (the Python SDK, charting, anything reading the JSON directly) was
     *       handed text where this method's contract promises a number.</li>
     *   <li>{@code BigDecimal} stays stringified: unlike HUGEINT it carries a scale, and a
     *       value that survives the magnitude test can still lose its last digit to
     *       IEEE-754.</li>
     *   <li>Dates, timestamps, times, arrays, structs and intervals are stringified — JSON has
     *       no native form, and their {@code toString()} is already the readable one.</li>
     * </ul>
     */
    static Object jsonSafe(Object val) {
        return switch (val) {
            case null -> null;
            case Integer i -> i;
            case Short s -> s;
            case Byte b -> b;
            case Boolean b -> b;
            case String s -> s;
            // Not Math.abs: abs(Long.MIN_VALUE) is itself negative, so the old form let exactly
            // that one value through as a number JSON.parse would round.
            case Long l -> withinJsSafeRange(l) ? l : l.toString();
            case java.math.BigInteger b ->
                    b.bitLength() < Long.SIZE && withinJsSafeRange(b.longValue())
                            ? (Object) b.longValue()
                            : b.toString();
            case Double d -> d.isNaN() || d.isInfinite() ? d.toString() : d;
            case Float f -> f.isNaN() || f.isInfinite() ? f.toString() : f;
            default -> val.toString();
        };
    }

    /** Can JSON hold {@code value} exactly? Beyond 2^53-1 a JS {@code Number} cannot. */
    private static boolean withinJsSafeRange(long value) {
        return value >= -JS_MAX_SAFE_INTEGER && value <= JS_MAX_SAFE_INTEGER;
    }

    private final MappingCatalog catalog;
    private final SnapshotResolver snapshots;
    private final Map<String, List<String>> enforcedByClass;
    private @Nullable Set<String> requiredClasses;
    private @Nullable ConnectionSetup connectionSetup;
    private Connection conn;

    public DuckDbExecutor(MappingCatalog catalog, SnapshotResolver snapshots) {
        this(catalog, snapshots, Map.of());
    }

    /**
     * Restrict {@link #prepare()} to the classes {@code sql} actually references, so the snapshots
     * behind every other class are never fetched. Call before {@code prepare()}; without it the
     * whole catalog is materialised.
     */
    public DuckDbExecutor onlyClassesReferencedBy(String sql) {
        this.requiredClasses = referencedClasses(catalog, sql);
        return this;
    }

    /**
     * The credential-bearing setup to run before the query — {@code httpfs} and a
     * {@code CREATE SECRET} per object store or HTTP location this query reads, and a secret plus
     * read-only {@code ATTACH} per live relational source. Populated by the resolver as it resolves
     * each dataset, so it is complete by the time {@link #prepare()} builds the DDL and applies it.
     * Call before {@code prepare()}; a query that reads only lake copies needs it not at all.
     *
     * <p>The statements it runs are never logged — see {@link ConnectionSetup}.
     */
    public DuckDbExecutor withConnectionSetup(@Nullable ConnectionSetup connectionSetup) {
        this.connectionSetup = connectionSetup;
        return this;
    }

    /**
     * The integrated classes whose DuckDB views appear in {@code sql}, by name.
     *
     * <p>Matching on the generated view names rather than parsing is deliberate: both entry points
     * — planner-generated SQL naming {@code u_<ds>_<class>}, and hand-written SQL naming
     * {@code int_<class>} — end up as a statement string, so one matcher covers both, and it does
     * not care which SQL dialect or quoting style produced it.
     *
     * <p>The match is word-bounded so {@code int_Paper} does not match {@code int_PaperDraft}, and
     * it deliberately errs towards <em>over</em>-inclusion: a view name appearing inside a string
     * literal builds a view nobody reads, which costs a snapshot fetch. Under-inclusion would
     * produce "table does not exist", so the asymmetry matters and the safe direction is the one
     * chosen.
     */
    static Set<String> referencedClasses(MappingCatalog catalog, String sql) {
        // Sources-tier alias names count as references too, credited to the SAME class that
        // buildDdl picks to emit the alias (aliasBackingClasses) — required, or a statement
        // naming only the alias would materialise nothing and fail with "table not found".
        Map<String, String> backingByPair = aliasBackingClasses(catalog);
        Map<String, List<String>> aliasesByClass = new LinkedHashMap<>();
        for (edu.upc.dtak.aran.core.domain.SourceCatalog.SourceTable t
                : catalog.sourceCatalog().tables()) {
            String backing = backingByPair.get(pairKey(t.datasetId(), t.sourceClassIri()));
            if (backing != null) {
                aliasesByClass.computeIfAbsent(backing, k -> new ArrayList<>()).add(t.sqlName());
            }
        }

        Set<String> required = new java.util.LinkedHashSet<>();
        for (MappingCatalog.IntegratedClass cls : catalog.classes().values()) {
            List<String> names = new ArrayList<>(List.of(
                    ViewNames.intView(cls.iri()), ViewNames.quarantineView(cls.iri())));
            names.addAll(aliasesByClass.getOrDefault(cls.iri(), List.of()));
            for (MappingCatalog.SourceView source : cls.sources()) {
                names.add(ViewNames.unionMember(source.datasetId(), cls.iri()));
                names.add(ViewNames.wrapperView(source.datasetId(), cls.iri()));
                names.add(ViewNames.srcView(source.datasetId()));
            }
            for (String name : names) {
                if (java.util.regex.Pattern.compile("\\b" + java.util.regex.Pattern.quote(name) + "\\b")
                        .matcher(sql).find()) {
                    required.add(cls.iri());
                    break;
                }
            }
        }
        return required;
    }

    /**
     * @param enforcedByClass integrated-class IRI → the enforced constraint expressions to
     *                        apply, each a SQL boolean predicate written against the class's
     *                        global-property <em>local names</em> (rewritten to the int_
     *                        view's IRI-named columns here). Classes absent from the map are
     *                        materialised unfiltered, exactly as before M6.
     */
    public DuckDbExecutor(MappingCatalog catalog, SnapshotResolver snapshots,
                          Map<String, List<String>> enforcedByClass) {
        this.catalog = catalog;
        this.snapshots = snapshots;
        this.enforcedByClass = enforcedByClass;
        try {
            this.conn = DuckDbSession.open();
        } catch (Exception e) {
            throw new RuntimeException("Failed to initialize DuckDB", e);
        }
    }

    /**
     * Does this read reach a live source — a remote database through a scanner or an attached
     * catalog, an object store over httpfs, or an Iceberg table? A live read's rows change under
     * it, so the wrapper-output cache never freezes one ({@link #applyWrapperOutputCache}).
     * Package-private so that rule is testable without a live extension download.
     *
     * <p>Four signals:
     * <ul>
     *   <li>{@code postgres_scan} — the table-function form of a Postgres read. No engine emits
     *       it any more (Postgres reads an attached catalog, below, so no view body carries its
     *       DSN); it stays a signal so that form can never be mistaken for a local read.</li>
     *   <li>{@link FederatedScan#ATTACH_ALIAS_PREFIX} — a table of an attached Postgres, MySQL or
     *       MariaDB catalog. No function name marks that read, so the reserved alias does;
     *       {@code WrapperSqlValidator} refuses it in every screened statement, so only the
     *       resolver can emit it.</li>
     *   <li>{@code s3://} — an object-storage read over httpfs ({@code read_parquet('s3://…')} and
     *       friends), emitted only by the query-engine resolver's object-storage branch.</li>
     *   <li>{@code iceberg_scan} — a live Iceberg table.</li>
     * </ul>
     *
     * <p>Like the {@code *_scan} signals this is a substring test, so a wrapper that put the literal
     * text {@code s3://} in a projection would also trip it; the caller therefore reads only the
     * resolver's own read expression, never a wrapper's text.
     */
    static boolean isFederated(List<String> ddl) {
        for (String statement : ddl) {
            String lower = statement.toLowerCase(Locale.ROOT);
            if (lower.contains("postgres_scan") || lower.contains(FederatedScan.ATTACH_ALIAS_PREFIX)
                    || lower.contains("s3://") || lower.contains("iceberg_scan")) {
                return true;
            }
        }
        return false;
    }

    // Package-private so ProductSqlExecutor can install the same scanner extensions before a
    // virtual product's graph-tier src_ view over a federated source binds — one copy of the
    // INSTALL/LOAD decision, not two that can drift. An attached Postgres, MySQL or MariaDB
    // catalog is not here: its extension load is part of its own setup
    // (ConnectionSetup.addAttachedCatalog), which must run before its src_ view can bind at all.
    static void ensureFederationExtensions(Statement stmt, List<String> ddl) throws SQLException {
        boolean needsPostgres = false;
        boolean needsIceberg = false;
        for (String statement : ddl) {
            String lower = statement.toLowerCase(Locale.ROOT);
            if (lower.contains("postgres_scan")) needsPostgres = true;
            if (lower.contains("iceberg_scan")) needsIceberg = true;
        }
        if (needsPostgres) {
            stmt.execute("INSTALL postgres;");
            stmt.execute("LOAD postgres;");
        }
        if (needsIceberg) {
            // iceberg_scan reads the metadata/manifests/files itself, over httpfs whatever the
            // scheme (s3:// or http(s)://) — so httpfs is loaded here even when no S3 secret was
            // registered on the connection (ConnectionSetup loads it only when it carries one).
            stmt.execute("INSTALL httpfs;");
            stmt.execute("LOAD httpfs;");
            stmt.execute("INSTALL iceberg;");
            stmt.execute("LOAD iceberg;");
        }
    }

    /**
     * The directories this connection may touch once {@link #prepare()} has locked it down.
     * Empty means no lockdown — see {@link #restrictFilesystemTo}.
     */
    private List<Path> allowedDirectories = List.of();

    /**
     * Confine the connection's filesystem access to {@code directories} — everything Aran
     * legitimately reads or writes, and nothing else.
     *
     * <p>This is the second layer under the SQL screen, and it exists because the first layer is
     * a screen: {@code WrapperSqlValidator} decides from the statement text what a query is
     * allowed to do, and a screen that has to keep up with an engine's syntax will eventually be
     * wrong about something. DuckDB's replacement scan already proved that once — a bare string
     * literal in {@code FROM} position reads a file while naming no function at all. The screen
     * now catches it; this makes the next miss cost a permission error instead of {@code /etc}.
     *
     * <p>Call before {@link #prepare()}. Without it the connection is unrestricted, which is what
     * the tests and the {@code explain} path — neither of which executes against real files —
     * want.
     */
    public DuckDbExecutor restrictFilesystemTo(List<Path> directories) {
        this.allowedDirectories = List.copyOf(directories);
        return this;
    }

    private @Nullable WrapperOutputCache wrapperCache;
    private Map<String, WrapperOutputCache.Spec> wrapperCacheSpecs = Map.of();

    /**
     * Serve eligible {@code w_} views from the {@link WrapperOutputCache} — the per-class,
     * join-key-sorted Parquet materialisation of the wrapper's output. {@code specs} is keyed by
     * wrapper view name and computed by the operator, which holds the catalog and the graph's
     * snapshot ids; classes absent from it (EXPANDED, identity wrappers, no snapshot) keep their
     * logical wrapper view untouched. Call before {@link #prepare()}; without it — the default,
     * and what {@code explain} and every pre-cache test gets — nothing changes.
     */
    public DuckDbExecutor withWrapperOutputCache(@Nullable WrapperOutputCache cache,
                                                 Map<String, WrapperOutputCache.Spec> specs) {
        this.wrapperCache = cache;
        this.wrapperCacheSpecs = Map.copyOf(specs);
        return this;
    }

    private @Nullable CacheLeases cacheLeases;

    /**
     * Lease each cached file this executor binds to the query holding {@code leases}, so
     * eviction leaves it alone until the query ends. Without it a bound file can be evicted
     * between prepare and run.
     */
    public DuckDbExecutor withCacheLeases(@Nullable CacheLeases leases) {
        this.cacheLeases = leases;
        return this;
    }

    private @Nullable String maxTempDirectorySize;

    /**
     * Cap what this connection may spill to its temporary directory, in DuckDB's size syntax
     * ({@code 10GiB}). Call before {@link #prepare()}, which sets it ahead of the lockdown: once
     * the configuration is locked no {@code SET} is accepted.
     */
    public DuckDbExecutor withMaxTempDirectorySize(@Nullable String size) {
        this.maxTempDirectorySize = size;
        return this;
    }

    /**
     * The statement that caps a session's spill. The cap is per session, because each session
     * spills to a directory of its own ({@code DuckDbSession}); without it one query sorting or
     * joining more than fits in memory could fill the disk every other query and the lake share.
     */
    static String maxTempDirectorySizeStatement(String size) {
        return "SET max_temp_directory_size='" + Names.sqlLiteral(size) + "'";
    }

    /**
     * The wall-clock ceiling on {@link #prepare()}, or {@code null} for none. Defaults to the
     * interactive ceiling {@link #run} applies.
     */
    private @Nullable Duration prepareCeiling = Duration.ofSeconds(DEFAULT_QUERY_TIMEOUT_SECONDS);

    /**
     * Bound {@link #prepare()} by {@code ceiling}; {@code null} lifts the bound, for the data
     * product build, a tracked background job. Call before {@code prepare()}.
     */
    public DuckDbExecutor withPrepareCeiling(@Nullable Duration ceiling) {
        this.prepareCeiling = ceiling;
        return this;
    }

    /**
     * Binds the views a statement reads, within {@link #withPrepareCeiling the prepare ceiling}.
     *
     * <p>Binding is not free: an attachment connects to a live source, a view over a remote file
     * reads its footer, a cache fill runs a whole wrapper. Without a ceiling here a slow source
     * held the request thread before the query's own timeout had even started.
     *
     * @throws QueryTimeoutException when the ceiling stopped it
     */
    @SuppressWarnings("try") // the watchdog resource is there to be closed before stmt is
    public void prepare() {
        PrepareWatchdog watchdog = new PrepareWatchdog(prepareCeiling);
        try (Statement stmt = conn.createStatement();
             PrepareWatchdog ignored = watchdog.watching(stmt)) {
            if (maxTempDirectorySize != null) {
                stmt.execute(maxTempDirectorySizeStatement(maxTempDirectorySize));
            }
            // Build the DDL first: resolving each dataset is what fills connectionSetup (an s3://
            // read expression for an object-storage source, and its CREATE SECRET registered as a
            // side effect), so it is complete by the time we apply it below.
            List<String> ddl = buildDdl(catalog, snapshots, enforcedByClass, requiredClasses);
            watchdog.check();
            ensureFederationExtensions(stmt, ddl);
            // httpfs + the per-repo S3 secrets, before any CREATE VIEW over read_parquet('s3://…')
            // binds — DuckDB may read the object's footer at view-creation time, which needs both.
            // ConnectionSetup never logs the secret-bearing statements it runs.
            if (connectionSetup != null) {
                watchdog.check();
                connectionSetup.applyTo(stmt);
            }
            watchdog.check();
            // The lockdown comes before the views bind: an Iceberg view reads its manifest list
            // and every manifest while it binds, and the manifests name files no screen has seen,
            // so a manifest on another host or on this machine's disk was fetched before the
            // allowlist held. It also comes before the cache fill: a fill executes the wrapper's
            // SQL, and on an unconfined connection a wrapper that slipped the screen would read
            // any file or URL and have its rows cached and served. The fill only writes inside the
            // tenant's cache directory, which the operator puts on the allowlist (queryFileRoots).
            // Rebinding w_ after int_/u_/alias exist is safe: DuckDB views resolve names at query
            // time, so every downstream view sees the rebound body.
            lockDown(stmt);
            if (connectionSetup != null) {
                watchdog.check();
                // Before any view binds: an iceberg_scan that cannot read a manifest while it binds
                // aborts the process on this engine, where the check fails the statement.
                connectionSetup.checkIcebergTables(stmt);
            }
            for (String statement : ddl) {
                watchdog.check();
                stmt.execute(statement);
            }
            watchdog.check();
            applyWrapperOutputCache(stmt, ddl, watchdog);
            watchdog.check();
        } catch (Exception e) {
            if (watchdog.expired()) {
                if (e instanceof QueryTimeoutException timeout) {
                    throw timeout;
                }
                // The user's message names only the phase; the statement's own error (a source's
                // connect failure, say) is what tells an operator which source to look at.
                log.warn("Preparing the sources stopped at its ceiling; the statement in progress"
                        + " reported: {}", rootMessage(e));
                throw QueryTimeoutException.preparing(watchdog.ceiling(), e);
            }
            throw new RuntimeException("Failed to prepare DuckDB executor: " + rootMessage(e), e);
        }
    }

    /**
     * Cancels {@link #prepare()}'s statement once the ceiling has passed. One statement's
     * {@code setQueryTimeout} would not do: prepare runs many statements, and each would get the
     * whole ceiling again. Closed before the statement is, under the same lock as the cancel, so a
     * late cancel can never reach the query that runs on this connection next.
     */
    private static final class PrepareWatchdog implements AutoCloseable {

        private static final ScheduledThreadPoolExecutor TIMER = newTimer();

        private final @Nullable Duration ceiling;
        private @Nullable Statement stmt;
        private @Nullable ScheduledFuture<?> pending;
        private boolean closed;
        private volatile boolean expired;

        PrepareWatchdog(@Nullable Duration ceiling) {
            this.ceiling = ceiling;
        }

        private static ScheduledThreadPoolExecutor newTimer() {
            ScheduledThreadPoolExecutor timer = new ScheduledThreadPoolExecutor(1, r -> {
                Thread t = new Thread(r, "aran-prepare-watchdog");
                t.setDaemon(true);
                return t;
            });
            timer.setRemoveOnCancelPolicy(true);
            return timer;
        }

        synchronized PrepareWatchdog watching(Statement statement) {
            this.stmt = statement;
            if (ceiling != null) {
                pending = TIMER.schedule(this::fire, ceiling.toNanos(), TimeUnit.NANOSECONDS);
            }
            return this;
        }

        private synchronized void fire() {
            if (closed) {
                return;
            }
            expired = true;
            try {
                if (stmt != null) {
                    stmt.cancel();
                }
            } catch (SQLException e) {
                log.debug("Cancelling a prepare past its ceiling failed", e);
            }
        }

        boolean expired() {
            return expired;
        }

        Duration ceiling() {
            return Objects.requireNonNull(ceiling);
        }

        /** Stops between two statements, where a cancel reaches nothing. */
        void check() {
            if (expired) {
                throw QueryTimeoutException.preparing(ceiling(), null);
            }
        }

        @Override
        public synchronized void close() {
            closed = true;
            if (pending != null) {
                pending.cancel(false);
            }
        }
    }

    /**
     * Rebind each spec'd {@code w_} view to its cached, sorted Parquet — filling on a miss by
     * executing the wrapper once ({@code COPY (SELECT * FROM w_… ORDER BY …)}) on this same
     * connection, which is the only place the {@code src_} binding it needs exists.
     *
     * <p>Two guards, both fail-open to the logical wrapper view (a cache must not be able to
     * break or wrongly freeze a query):
     * <ul>
     *   <li>Only views this DDL actually defined participate — touching a pruned class's spec
     *       would make {@code resolveReadExpression} download a snapshot nothing reads.</li>
     *   <li>The dataset's resolver expression is re-checked with {@link #isFederated}: a live
     *       scan is never cached, whatever the spec claims, because a frozen copy of a federated
     *       source is a wrong answer, not a slow one.</li>
     * </ul>
     *
     * <p>The rows are identical by construction (the cache key binds snapshot + wrapper text), so
     * the logical plan {@code explain} renders stays truthful; what changes is only the physical
     * source the {@code w_} name resolves to — documented in {@code WrapperOutputCache}.
     */
    private void applyWrapperOutputCache(Statement stmt, List<String> ddl,
                                         PrepareWatchdog watchdog) {
        WrapperOutputCache cache = wrapperCache;
        if (cache == null || wrapperCacheSpecs.isEmpty()) {
            return;
        }
        for (Map.Entry<String, WrapperOutputCache.Spec> e : wrapperCacheSpecs.entrySet()) {
            // Outside the try below, which swallows a fill's failure, the ceiling's included.
            watchdog.check();
            String wView = e.getKey();
            WrapperOutputCache.Spec spec = e.getValue();
            try {
                String prefix = "CREATE OR REPLACE VIEW " + wView + " AS ";
                if (ddl.stream().noneMatch(s -> s.startsWith(prefix))) {
                    continue; // pruned out of this statement's classes
                }
                if (isFederated(List.of(snapshots.resolveReadExpression(spec.datasetId())))) {
                    continue;
                }
                Optional<Path> cached = cache.get(spec.key(), cacheLeases);
                if (cached.isEmpty()) {
                    cached = cache.fillFrom(spec.key(), stmt, fillSelect(wView, spec.sortColumns()),
                            cacheLeases);
                }
                if (cached.isPresent()) {
                    stmt.execute(prefix + "SELECT * FROM " + SnapshotFormats.readParquet(cached.get()));
                }
            } catch (Exception ex) {
                log.debug("Wrapper-output cache pass failed for {} — the logical wrapper view"
                        + " stands", wView, ex);
            }
        }
    }

    /** {@code SELECT * FROM w_… [ORDER BY "k1", "k2"]} — the fill's engine-built body. */
    static String fillSelect(String wrapperViewName, List<String> sortColumns) {
        if (sortColumns.isEmpty()) {
            return "SELECT * FROM " + wrapperViewName;
        }
        String order = sortColumns.stream()
                .map(Names::sqlIdentifier)
                .collect(Collectors.joining(", "));
        return "SELECT * FROM " + wrapperViewName + " ORDER BY " + order;
    }

    /**
     * Closes the connection's filesystem and network access to everything but
     * {@link #allowedDirectories} and the remote prefixes its sources registered on
     * {@link #connectionSetup}, then locks the configuration so the statement about to run cannot
     * reopen it. See {@link #lockDownFilesystem} for the sequence and what it was verified to do.
     *
     * <p>Runs after {@link #ensureFederationExtensions} and the connection setup, whose
     * {@code INSTALL}/{@code LOAD}, secrets and {@code ATTACH} are refused once it has run, and
     * before the views bind: an Iceberg view reads its metadata file, its manifest list and every
     * manifest while it binds, and only the engine sees the paths inside the manifests.
     */
    private void lockDown(Statement stmt) throws SQLException {
        if (allowedDirectories.isEmpty()) {
            return;
        }
        lockDownFilesystem(stmt, allowedDirectories,
                connectionSetup == null ? List.of() : connectionSetup.readPrefixes());
    }

    /**
     * Confines the connection to {@code directories} and {@code remotePrefixes} and locks its
     * configuration: the one sequence every SQL-accepting path of the engine runs before the
     * statement it was given ({@code WrapperVerifier} and {@code ProductSqlExecutor} call it too).
     *
     * <p><b>The order is the whole trick, and it is not the order you would guess.</b>
     * {@code allowed_directories} on its own does nothing at all — verified against DuckDB
     * 1.3.1, which happily read {@code /etc} with an allowlist set. It is not a restriction but
     * an <em>exemption list</em>, and it only means anything once
     * {@code enable_external_access=false} has taken the filesystem away. Setting the allowlist
     * second would be worse than useless: it would look like a control and be none.
     *
     * <p><b>Remote reads are confined by the same list.</b> Verified on the pinned 1.5.5 with an
     * Iceberg table served over HTTP and a fake S3 endpoint, each statement on a connection that
     * had loaded {@code httpfs} and {@code iceberg} and then run this sequence:
     * <ul>
     *   <li>an entry {@code http://host:port/t/} admits {@code iceberg_scan} of a table whose
     *       metadata, manifests and data are under it, and {@code read_parquet} of a file under
     *       it; an {@code s3://bucket/t/} entry does the same for {@code s3://} (the read got as
     *       far as dialling the endpoint), and the prefix is matched as written, so an
     *       {@code s3a://} spelling of the same object is refused;</li>
     *   <li>the same table with its data file under another path or host, a data file on the local
     *       disk, a remote file outside every entry, {@code iceberg_scan} of a local metadata file
     *       and {@code read_text('/etc/hostname')} each fail with "Permission Error: Cannot access
     *       file … file system operations are disabled by configuration";</li>
     *   <li>a table of a Postgres or MySQL catalog attached before the sequence still reads, as
     *       does a view over it; a new {@code ATTACH} is refused. So a query over an attached
     *       catalog is locked down like any other, which it was not before: the sequence was
     *       skipped for every query with a live source;</li>
     *   <li>the first remote read after the sequence fails with "Cannot access directory
     *       ~/.duckdb/stored_secrets" unless something has started DuckDB's secret manager
     *       before it: a {@code CREATE SECRET} does, and so does the {@code duckdb_secrets()}
     *       read below, which this method runs for a connection that has no secret (an Iceberg
     *       table over plain http). {@code SET allow_persistent_secrets=false} also works, but
     *       DuckDB refuses it once a secret exists;</li>
     *   <li>an https read through a CA file set before the sequence still verifies: the
     *       certificate file is not read through DuckDB's filesystem;</li>
     *   <li>{@code SET enable_external_access=true}, {@code SET allowed_directories=['/']} and
     *       {@code RESET lock_configuration} are each refused afterwards;</li>
     *   <li>a manifest that a table's manifest list places outside the entries is refused while
     *       the view binds, which is why the callers lock down before they create views. But a
     *       manifest {@code iceberg_scan} cannot read while it binds, refused or answering 404
     *       alike, aborts the whole process on this engine, so every caller first reads the
     *       manifests through {@code IcebergScanExpression.checkManifestsReadable}, which fails
     *       the statement instead; its javadoc says what that leaves open.</li>
     * </ul>
     * {@code DuckDbLockdownTest} and {@code DuckDbRemoteLockdownTest} assert the end state; re-run
     * them on any engine bump, because this is a security control whose behaviour is
     * engine-defined, not ours. Two gaps in the remote half, verified the same way: the list is
     * checked against the URL DuckDB is asked to open, and {@code httpfs} follows an HTTP
     * redirect to any host without checking it again (no setting turns that off on 1.5.5, under
     * either client implementation); and an entry is matched as written, so
     * {@code http://host/t/../other} or its {@code %2e%2e} spelling is under {@code http://host/t/}
     * and is read from wherever the server normalises it to. The outbound guard refuses a dot
     * segment in every location Aran is given, but a path inside a manifest reaches only the
     * engine. So a file under a table's prefix whose server redirects, or a manifest that names a
     * dot segment, still reaches another path or host. One gap the list cannot close: {@code postgres_scan} with a
     * connection string still connects after the sequence on 1.5.5, so the SQL screen's refusal of
     * every {@code postgres_*} function stays the control for it.
     */
    static void lockDownFilesystem(Statement stmt, List<Path> directories, List<String> remotePrefixes)
            throws SQLException {
        if (!remotePrefixes.isEmpty()) {
            stmt.execute("SELECT count(*) FROM duckdb_secrets()");
        }
        List<String> entries = new ArrayList<>();
        for (Path directory : directories) {
            entries.add("'" + Names.sqlLiteral(directory.toAbsolutePath().toString()) + "'");
        }
        for (String prefix : remotePrefixes) {
            entries.add("'" + Names.sqlLiteral(prefix) + "'");
        }
        stmt.execute("SET allowed_directories=[" + String.join(", ", entries) + "]");
        stmt.execute("SET enable_external_access=false");
        stmt.execute("SET lock_configuration=true");
    }

    /**
     * Builds the ordered list of {@code CREATE OR REPLACE VIEW} statements that materialise
     * the GAV unfolding for the given catalog — the {@code src_*} source views, the
     * {@code w_*_*} per-class wrappers, and the {@code int_*} UNION ALL views the engine
     * queries against. This is the textual GAV unfolding: each integrated class becomes the
     * union of its source wrappers, with every source projected onto the same global-column
     * vector (missing properties padded with NULL) so the UNION ALL is well-typed.
     *
     * <p>Kept as a pure function (no JDBC) so it can serve two callers identically:
     * {@link #prepare()} executes the statements, while the query engine's <em>explain</em>
     * surface renders them for inspection. Because both go through here, what you see in
     * explain is exactly what runs.
     */
    public static List<String> buildDdl(MappingCatalog catalog, SnapshotResolver snapshots) {
        return buildDdl(catalog, snapshots, Map.of());
    }

    /**
     * As {@link #buildDdl(MappingCatalog, SnapshotResolver)}, but each integrated class named
     * in {@code enforcedByClass} has its {@code int_} view filtered by the class's enforced
     * denial constraints ({@code WHERE (c1) AND (c2) …}) and gains a companion quarantine
     * view {@code q_<Class>} holding every row the filter does not keep
     * ({@code WHERE ((c1) AND …) IS NOT TRUE}): a row the conjunction is FALSE or NULL on.
     *
     * <p>Constraint expressions are authored against the class's global-property <em>local
     * names</em> (what the workbench and catalog show); the {@code int_} view exposes columns
     * named by their full global-property IRI, so each bare identifier that matches a known
     * local name is rewritten to the quoted IRI before it is spliced in.
     */
    public static List<String> buildDdl(MappingCatalog catalog, SnapshotResolver snapshots,
                                        Map<String, List<String>> enforcedByClass) {
        return buildDdl(catalog, snapshots, enforcedByClass, null);
    }

    /**
     * As above, but restricted to {@code requiredClasses} — the integrated-class IRIs whose views
     * the statement about to run actually names. {@code null} means "the whole catalog", which is
     * what {@code explain} wants.
     *
     * <p>Building the whole catalog is what the query path used to do, and the cost is not the
     * {@code CREATE VIEW} statements — it is that {@link SnapshotResolver} is invoked for every
     * source of every class, and the resolver <em>downloads the snapshot</em>. A single-class
     * query over a twenty-dataset catalog therefore pulled all twenty snapshots out of the lake,
     * wrote them all to disk, built eighty-odd views, read one of them, and deleted everything.
     * The download count per query was the size of the catalog, not the size of the query.
     */
    public static List<String> buildDdl(MappingCatalog catalog, SnapshotResolver snapshots,
                                        Map<String, List<String>> enforcedByClass,
                                        @Nullable Set<String> requiredClasses) {
        List<String> ddl = new ArrayList<>();
        // Sources-tier alias names, computed over the WHOLE catalog before any pruning —
        // SourceCatalog's collision suffixes depend on every claimant, so a pruned build must
        // not hand the same table a different name than an unpruned one.
        edu.upc.dtak.aran.core.domain.SourceCatalog sourceCatalog = catalog.sourceCatalog();
        Map<String, String> backingClassByPair = aliasBackingClasses(catalog);

        // The JDBC tree lists the alias tables under a schema named `sources`, so clients write
        // `sources.acm` — which only resolves if that schema really exists. Found live by
        // JdbcRealClientIT (V28); same move ProductSqlExecutor makes for `products`.
        boolean anyAlias = !sourceCatalog.tables().isEmpty()
                && (requiredClasses == null
                        || backingClassByPair.values().stream().anyMatch(requiredClasses::contains));
        if (anyAlias) {
            ddl.add("CREATE SCHEMA IF NOT EXISTS sources");
        }

        for (MappingCatalog.IntegratedClass intClass : catalog.classes().values()) {
            if (requiredClasses != null && !requiredClasses.contains(intClass.iri())) {
                continue;
            }
            List<String> wrapperViews = new ArrayList<>();
            List<String> globalColumns = intClass.globalColumns();
            List<String> constraints = enforcedByClass.getOrDefault(intClass.iri(), List.of());
            // Rewritten once per class and reused by every u_ member and by int_/q_. Built at its
            // first use inside the source loop, as each member used to build its own, so a
            // rewrite that throws still does so after the first source resolved, and never for a
            // class with no sources (which gets no int_ view either).
            String conjunction = null;

            for (MappingCatalog.SourceView srcView : intClass.sources()) {
                String datasetId = srcView.datasetId();

                // 1. src_<datasetId> view — the raw snapshot, read via the resolver.
                String srcViewName = ViewNames.srcView(datasetId);
                String readExpr = snapshots.resolveReadExpression(datasetId);
                ddl.add("CREATE OR REPLACE VIEW " + srcViewName + " AS SELECT * FROM " + readExpr);

                // 2. w_<datasetId>_<classHash> view — the per-class wrapper SQL with the
                //    ${SNAPSHOT} placeholder bound to the src_ view.
                String wrapperViewName = ViewNames.wrapperView(datasetId, intClass.iri());
                String sql = srcView.wrapperSql().replace("${SNAPSHOT}", srcViewName);
                ddl.add("CREATE OR REPLACE VIEW " + wrapperViewName + " AS " + sql);

                // 2b. Sources-tier alias: the SourceCatalog-named view a SQL author types.
                // Backed on w_ (not u_) so it keeps source-native shape — including rows that
                // denial constraints quarantine, a documented property of the tier. A source
                // class feeding several integrated classes has one wrapper view per class with
                // identical contents; the class chosen by aliasBackingClasses emits the alias,
                // so it appears exactly once and the choice does not depend on map order.
                if (!srcView.srcClass().isEmpty()
                        && intClass.iri().equals(
                                backingClassByPair.get(pairKey(datasetId, srcView.srcClass())))) {
                    var aliasTable = sourceCatalog.byRef(datasetId, srcView.srcClass());
                    String aliasProjection = aliasProjection(srcView);
                    if (aliasTable.isPresent() && !aliasProjection.isEmpty()) {
                        // Quoted: a source table called `order` or `group` keeps that name
                        // through SourceCatalog, and an unquoted reserved word here failed
                        // prepare() for every graph-tier query touching the class (S7-8).
                        String alias = Names.sqlIdentifier(aliasTable.get().sqlName());
                        ddl.add("CREATE OR REPLACE VIEW " + alias + " AS SELECT "
                                + aliasProjection + " FROM " + wrapperViewName);
                        // The same table under its schema-qualified name, so `sources.acm`
                        // (what the JDBC tree advertises) and bare `acm` (what the workbench
                        // panel shows) are one view, not two definitions. The body must say
                        // `main.` — inside schema `sources` an unqualified name binds to the
                        // view's own schema first, which is the view itself, recursively.
                        ddl.add("CREATE OR REPLACE VIEW sources." + alias
                                + " AS SELECT * FROM main." + alias);
                    }
                }

                // 3. Project to match global columns order exactly for UNION ALL. TRY_CAST, not
                // CAST: a dirty cell must degrade to NULL — what the padding path (the NULL
                // branch below) always produced — never fail a query that used to run.
                String projection = globalColumns.isEmpty() ? "*" : globalColumns.stream()
                        .map(c -> {
                            SqlTypeName type = XsdTypes.widenedType(intClass, c);
                            String quotedGlobal = Names.sqlIdentifier(c);
                            String srcCol = srcView.columnMap().get(c);
                            if (srcCol != null) {
                                String quotedSrc = Names.sqlIdentifier(srcCol);
                                if (type == SqlTypeName.VARCHAR) {
                                    return quotedSrc + " AS " + quotedGlobal;
                                }
                                return "TRY_CAST(" + quotedSrc + " AS " + XsdTypes.duckType(type)
                                        + ") AS " + quotedGlobal;
                            } else {
                                // Defensive: a production catalog can't reach type != VARCHAR here
                                // (QUERY 1 always writes columnMap and columnTypes together), so
                                // only a hand-built catalog exercises the CAST(NULL AS ...) below.
                                if (type == SqlTypeName.VARCHAR) {
                                    return "NULL AS " + quotedGlobal;
                                }
                                return "CAST(NULL AS " + XsdTypes.duckType(type) + ") AS " + quotedGlobal;
                            }
                        })
                        .collect(Collectors.joining(", "));

                wrapperViews.add("SELECT " + projection + " FROM " + wrapperViewName);

                // 3b. u_<datasetId>_<classHash> — the same projected union member, named.
                //
                // int_ below inlines these projections and filters the union as a whole, which
                // makes the union invisible to Calcite: it can only scan int_ as one opaque
                // table, so per-source row counts and keys are aggregated away before the cost
                // model sees them. Naming each member lets the planner put the UNION ALL in the
                // RelNode tree and attach that source's own statistics to its branch.
                //
                // The enforced constraints are applied HERE, per member, rather than once above
                // the union. Selection distributes over union — σ(A ∪ B) = σ(A) ∪ σ(B), and that
                // holds for bag semantics too — so a union of filtered members is exactly int_.
                // Without this, a planner that unions the members directly would silently stop
                // enforcing denial constraints and surface quarantined rows.
                String memberBody = "SELECT " + projection + " FROM " + wrapperViewName;
                if (!constraints.isEmpty()) {
                    if (conjunction == null) {
                        conjunction = constraintConjunction(intClass, constraints);
                    }
                    memberBody = "SELECT * FROM (" + memberBody + ") _u WHERE " + conjunction;
                }
                ddl.add("CREATE OR REPLACE VIEW " + ViewNames.unionMember(datasetId, intClass.iri())
                        + " AS " + memberBody);
            }

            // 4. int_<classHash> view as UNION ALL (never UNION — set semantics would
            //    silently drop genuinely duplicate tuples coming from overlapping sources).
            if (!wrapperViews.isEmpty()) {
                String intViewName = ViewNames.intView(intClass.iri());
                String unionAll = String.join(" UNION ALL ", wrapperViews);

                if (constraints.isEmpty()) {
                    ddl.add("CREATE OR REPLACE VIEW " + intViewName + " AS " + unionAll);
                } else {
                    // Set by the first member above, since wrapperViews is not empty.
                    ddl.add("CREATE OR REPLACE VIEW " + intViewName
                            + " AS SELECT * FROM (" + unionAll + ") _int WHERE " + conjunction);
                    // q_<classHash>: every row int_ does not keep. IS NOT TRUE, not NOT (…): a row
                    // the conjunction is NULL on satisfies neither WHERE (c) nor WHERE NOT (c), so
                    // NOT would let it vanish from both views; this way each row of the union is
                    // in exactly one of int_ and q_.
                    ddl.add("CREATE OR REPLACE VIEW " + ViewNames.quarantineView(intClass.iri())
                            + " AS SELECT * FROM (" + unionAll + ") _q WHERE (" + conjunction
                            + ") IS NOT TRUE");
                }
            }
        }
        return ddl;
    }

    /**
     * A class's enforced constraints as one conjunction: each predicate's local-name identifiers
     * rewritten to the int_ view's IRI-named columns, then ANDed.
     */
    private static String constraintConjunction(MappingCatalog.IntegratedClass intClass,
                                                List<String> constraints) {
        return constraints.stream()
                .map(expr -> enforcedPredicate(intClass, expr))
                .collect(Collectors.joining(" AND "));
    }

    /**
     * Execute a statement that returns no result set — the M8 materializer's
     * {@code COPY (…) TO '<tmp>.parquet'} (the JDBC driver rejects COPY through
     * {@code executeQuery}). Runs on the same connection as {@link #prepare()}'s views.
     */
    public void execute(String sql) {
        try (Statement stmt = conn.createStatement()) {
            stmt.execute(sql);
        } catch (Exception e) {
            throw new RuntimeException("Statement execution failed: " + rootMessage(e), e);
        }
    }

    /**
     * As {@link #execute(String)}, stopped once it has run for {@code ceiling}. For a {@code COPY}
     * run on a request thread — an export, a JDBC read — where nothing else stops a runaway
     * statement: without it the request thread and this connection stay pinned until the
     * statement ends, long after the client has given up.
     *
     * @throws QueryTimeoutException when the ceiling stopped it
     */
    public void execute(String sql, Duration ceiling) {
        long started = System.nanoTime();
        try (Statement stmt = conn.createStatement()) {
            stmt.setQueryTimeout(QueryTimeoutException.seconds(ceiling));
            stmt.execute(sql);
        } catch (SQLException e) {
            if (QueryTimeoutException.stoppedAt(e, started, ceiling)) {
                throw QueryTimeoutException.resultCopy(ceiling, e);
            }
            throw new RuntimeException("Statement execution failed: " + rootMessage(e), e);
        }
    }

    /**
     * Wall-clock ceiling on a single interactive query.
     *
     * <p>Without one, a query that never finishes — a cross join over two attached-catalog reads
     * is enough — pins the request thread and its DuckDB connection until the client gives up,
     * and the server never learns it should stop. DuckDB's JDBC driver honours
     * {@code setQueryTimeout} (it schedules {@code Statement.cancel}) and raises
     * {@code INTERRUPT Error: Interrupted!} on expiry.
     *
     * <p>Applied to {@link #run}. A materialising {@code COPY} on a request thread takes the longer
     * ceiling its caller passes to {@link #execute(String, Duration)}; {@link #execute(String)}
     * has none, for the data-product build, a tracked background job that is legitimately
     * long-running.
     */
    private static final int DEFAULT_QUERY_TIMEOUT_SECONDS = 120;

    private int queryTimeoutSeconds = DEFAULT_QUERY_TIMEOUT_SECONDS;

    /** The ceiling {@link #run} applies, in seconds. */
    public int queryTimeoutSeconds() {
        return queryTimeoutSeconds;
    }

    /** Override the ceiling — a positive number of seconds. */
    public void setQueryTimeoutSeconds(int seconds) {
        if (seconds <= 0) {
            throw new IllegalArgumentException("query timeout must be positive: " + seconds);
        }
        this.queryTimeoutSeconds = seconds;
    }

    /** @throws QueryTimeoutException when the ceiling stopped it */
    public QueryResult run(String sql) {
        long started = System.nanoTime();
        try (Statement stmt = conn.createStatement()) {
            stmt.setQueryTimeout(queryTimeoutSeconds);
            return collect(stmt, sql);
        } catch (Exception e) {
            Duration ceiling = Duration.ofSeconds(queryTimeoutSeconds);
            if (e instanceof SQLException sqlError
                    && QueryTimeoutException.stoppedAt(sqlError, started, ceiling)) {
                throw QueryTimeoutException.pageQuery(ceiling, e);
            }
            throw new RuntimeException("Query execution failed: " + rootMessage(e), e);
        }
    }

    /**
     * Run {@code sql} on {@code stmt} and read every row through {@link #jsonSafe}. Shared with
     * {@code preview-parquet}, which runs on its own connection and sets no timeout.
     */
    static QueryResult collect(Statement stmt, String sql) throws Exception {
        try (ResultSet rs = stmt.executeQuery(sql)) {
            ResultSetMetaData meta = rs.getMetaData();
            int colCount = meta.getColumnCount();
            List<String> headers = new ArrayList<>();
            for (int i = 1; i <= colCount; i++) {
                headers.add(meta.getColumnLabel(i));
            }

            List<List<Object>> rows = new ArrayList<>();
            while (rs.next()) {
                List<Object> row = new ArrayList<>();
                for (int i = 1; i <= colCount; i++) {
                    row.add(jsonSafe(rs.getObject(i)));
                }
                rows.add(row);
            }

            return new QueryResult(headers, rows);
        }
    }

    /**
     * The deepest cause's message.
     *
     * <p>Every failure here used to be wrapped in a {@code RuntimeException} whose message was a
     * fixed string, and {@code QueryEngineOperator}'s catch-all reports {@code e.getMessage()}.
     * So a user who mistyped a column name was told "Query execution failed" and nothing else —
     * DuckDB's "Binder Error: Referenced column … not found" never left the server.
     */
    private static String rootMessage(Throwable t) {
        Throwable root = t;
        while (root.getCause() != null && root.getCause() != root) {
            root = root.getCause();
        }
        String message = root.getMessage();
        return message == null || message.isBlank() ? root.getClass().getSimpleName() : EngineErrors.duckDbText(message);
    }

    /**
     * Narrowed from {@code throws Exception} to {@code throws SQLException}: the body only
     * closes a JDBC connection, and the wider signature made every try-with-resources over
     * this class warn that it could throw InterruptedException.
     */
    @Override
    public void close() throws java.sql.SQLException {
        if (conn != null && !conn.isClosed()) {
            conn.close();
        }
    }


    private static String pairKey(String datasetId, String srcClass) {
        return datasetId + "\u0000" + srcClass;
    }

    /**
     * Which integrated class emits each source class's alias view. A source class feeding
     * several integrated classes has one wrapper view per class, all with identical contents;
     * the alias must back exactly one of them, chosen by smallest class IRI so the pick is a
     * function of the catalog and not of {@code classes()}'s map iteration order.
     * {@link #referencedClasses} must agree with this choice, or a statement naming only the
     * alias would materialise a different class than the one the alias reads from.
     */
    static Map<String, String> aliasBackingClasses(MappingCatalog catalog) {
        Map<String, String> backing = new LinkedHashMap<>();
        for (MappingCatalog.IntegratedClass cls : catalog.classes().values()) {
            for (MappingCatalog.SourceView sv : cls.sources()) {
                if (!sv.srcClass().isEmpty()) {
                    backing.merge(pairKey(sv.datasetId(), sv.srcClass()), cls.iri(),
                            (a, b) -> a.compareTo(b) <= 0 ? a : b);
                }
            }
        }
        return backing;
    }

    /**
     * The alias view's projection: every wrapper column (a source property IRI) aliased to its
     * local name, sorted by local name so the shape is deterministic. Distinct first — a join
     * key is routinely a sub-property of both a datatype IR and P_l, so {@code columnMap}
     * carries the same source column under two global keys, and projecting it twice is a
     * duplicate-column error for the whole view.
     */
    private static String aliasProjection(MappingCatalog.SourceView srcView) {
        return srcView.columnMap().values().stream()
                .distinct()
                .sorted(java.util.Comparator
                        .comparing((String iri) -> Names.localName(iri))
                        .thenComparing(iri -> iri))
                .map(iri -> Names.sqlIdentifier(iri) + " AS "
                        + Names.sqlIdentifier(Names.localName(iri)))
                .collect(Collectors.joining(", "));
    }

    /**
     * Local property name → full global-property IRI for one integrated class — the inverse
     * of the display mapping the catalog exposes.
     *
     * <p>Delegates to {@link ConstraintRewriter#localNameToIri}: {@code OqlPlanner} builds the
     * same map to parse the same constraints into planner predicates, and a private second copy
     * here would let the two disagree about which IRI a colliding local name means.
     */
    private static Map<String, String> localToGlobal(MappingCatalog.IntegratedClass intClass) {
        return ConstraintRewriter.localNameToIri(intClass.globalColumns());
    }

    /**
     * Rewrite a constraint predicate so its bare identifiers reference the {@code int_} view's
     * IRI-named columns — see {@link ConstraintRewriter#rewriteToIriColumns}, which owns the
     * tokeniser now that the planner parses the same rewritten text.
     */
    static String rewriteConstraint(String expr, Map<String, String> localToGlobal) {
        return ConstraintRewriter.rewriteToIriColumns(expr, localToGlobal);
    }

    /**
     * {@code expr} as the predicate the {@code int_} view of {@code intClass} would carry — the same
     * rewrite the view body applies, so a count over it measures exactly what enforcing it filters.
     */
    static String constraintPredicate(MappingCatalog.IntegratedClass intClass, String expr) {
        return rewriteConstraint(expr, localToGlobal(intClass));
    }

    /**
     * {@code expr} exactly as the {@code u_}, {@code int_} and {@code q_} view bodies splice it,
     * brackets included. {@code validate-constraint} explains this text: an expression that is
     * valid bare and not in brackets ({@code year > 0 LIMIT 1}) passed a check of the bare form
     * and then broke every query on its class once enforced.
     */
    static String enforcedPredicate(MappingCatalog.IntegratedClass intClass, String expr) {
        return "(" + constraintPredicate(intClass, expr) + ")";
    }
}
