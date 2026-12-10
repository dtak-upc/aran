package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.domain.DriverDownloader;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.service.JdbcDriverRegistry;
import edu.upc.dtak.aran.core.source.CatalogHarvestQueries;
import edu.upc.dtak.aran.core.source.Harvest;
import edu.upc.dtak.aran.core.source.RelationalEngine;
import edu.upc.dtak.aran.core.source.RelationalEngines;
import java.sql.Connection;
import java.sql.Driver;
import java.util.Optional;
import java.util.Properties;
import org.jspecify.annotations.NullMarked;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * Resolves a {@link RelationalDatabaseRepository} to a live connection and harvests its catalog.
 *
 * <p>The wiring layer for {@link JdbcCatalogHarvester}: engine lookup, JDBC URL, driver, and
 * credentials — the same path {@code JdbcTableExtractor} and the relational connection test
 * ({@code JdbcConnectionTester}) already use. Drivers come from {@link
 * DriverDownloader}: pinned coordinates and SHA-256 hashes from {@link JdbcDriverRegistry}, loaded
 * in a sandboxed classloader. Opening a connection any other way here would be a second, weaker
 * copy of a security control — the same reasoning {@code JdbcTableExtractor}'s javadoc gives.
 *
 * <h2>Best-effort — never throws</h2>
 *
 * <p>A catalog harvest feeds cost estimation; it must never be the reason a query, a plan, or a
 * registration flow fails. Every failure this class can hit itself — the engine is unknown, it
 * declares no {@link CatalogHarvestQueries}, no driver is registered for it, the driver could not
 * be loaded, the host is unreachable, the credentials are wrong — degrades to {@link
 * Harvest#EMPTY} behind a single WARN log line. (A failure reading only <em>one</em> catalog view
 * once connected is handled one layer in, by {@link JdbcCatalogHarvester}, which can return a
 * partial harvest — this class's own catch is for the connection itself never succeeding at all.)
 *
 * <h2>Credential hygiene</h2>
 *
 * <p>The WARN log line below names the engine, host and port — already public, since a user typed
 * them into a registration form — and the driver's own exception message. It never logs {@code
 * repo} itself (its generated {@code toString()} would include the plaintext password), the
 * {@link Properties} carrying the credentials, or the connection URL's argument list.
 *
 * <h2>The connection is bounded: a dead or silent database fails fast, never hangs</h2>
 *
 * <p>{@code DatasetService.registerDataset} calls {@link #harvest} inline, on the request thread,
 * right after the row lands. A blackholed host answers nothing, so an unbounded connect waits out
 * the OS's TCP retry schedule (commonly 60 to 130 s); a server that accepts and then never speaks
 * holds an unbounded read for ever. Either would hang the user's request, and registering a
 * dataset against such an address would be a cheap way to tie one up. The connection therefore
 * takes {@link JdbcDriverRegistry#connectionProperties} with the interactive probes' socket
 * timeout: the harvest reads catalogue tables only, so it has no legitimate long silence. A
 * timeout is one more "could not connect" failure, swallowed into {@link Harvest#EMPTY} behind a
 * WARN like the others.
 */
@NullMarked
@Component
public final class RelationalCatalogHarvestService {

    private static final Logger log = LoggerFactory.getLogger(RelationalCatalogHarvestService.class);

    private final DriverDownloader drivers;
    private final edu.upc.dtak.aran.core.net.OutboundAddressGuard addressGuard;
    private final JdbcCatalogHarvester harvester = new JdbcCatalogHarvester();

    public RelationalCatalogHarvestService(DriverDownloader drivers,
            edu.upc.dtak.aran.core.net.OutboundAddressGuard addressGuard) {
        this.drivers = drivers;
        this.addressGuard = addressGuard;
    }

    /** The harvest's driver properties; a pure function, so a test can pin its bounds. */
    static Properties connectionProperties(RelationalDatabaseRepository repo) {
        return JdbcDriverRegistry.connectionProperties(repo.engine(), repo.username(), repo.password(),
                JdbcDriverRegistry.PROBE_SOCKET_TIMEOUT);
    }

    /** Best-effort: always returns a {@link Harvest}, never throws. See the class javadoc. */
    public Harvest harvest(RelationalDatabaseRepository repo) {
        Optional<RelationalEngine> engine = RelationalEngines.defaults().find(repo.engine());
        if (engine.isEmpty()) {
            return Harvest.EMPTY;
        }
        Optional<CatalogHarvestQueries> queries = engine.get().catalogHarvestQueries();
        if (queries.isEmpty()) {
            // Absent-by-default capability: this engine has never claimed it can harvest.
            return Harvest.EMPTY;
        }
        Optional<JdbcDriverRegistry.DriverMetadata> meta = JdbcDriverRegistry.get(repo.engine());
        if (meta.isEmpty()) {
            return Harvest.EMPTY;
        }

        String url = meta.get().url(repo.host(), repo.port(), repo.database());

        try {
            // Screen the target host before connecting (sec-audit F-S1-1). A blocked host lands in
            // the best-effort catch below (BlockedHostException is a RuntimeException), so harvest
            // simply yields no edges rather than throwing — the class's non-throwing contract holds.
            addressGuard.checkHost(repo.host(), repo.port());

            Driver driver = drivers.loadDriver(repo.engine());
            Properties props = connectionProperties(repo);

            try (Connection conn = driver.connect(url, props)) {
                if (conn == null) {
                    log.warn("catalog harvest: the {} driver did not accept a connection to {}:{}",
                            repo.engine(), repo.host(), repo.port());
                    return Harvest.EMPTY;
                }
                return harvester.harvest(conn, queries.get(), repo.schema());
            }
        } catch (Exception e) {
            // Broad on purpose: DriverDownloader.loadDriver declares "throws Exception", and an
            // unreachable host or a rejected password both land here as a checked SQLException.
            // Never rethrown — see the class javadoc's best-effort contract. Never Throwable: a
            // genuine Error (e.g. OutOfMemoryError) still propagates rather than being swallowed.
            log.warn("catalog harvest could not connect to {} at {}:{} — {}",
                    repo.engine(), repo.host(), repo.port(), e.getMessage());
            return Harvest.EMPTY;
        }
    }
}
