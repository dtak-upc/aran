package edu.upc.dtak.aran.core.source.engines;

import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.source.FederatedScan;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The three attached-catalog engines' statements, byte for byte, over values that exercise every
 * escape: a quote in the user, the password and the schema, a non-default port, and a null
 * password. These statements carry the source's credentials and are what a live source is dialled
 * with, so no offline test can watch them work — the exact text is the contract.
 */
@DisplayName("Attached-catalog scans — Postgres, MySQL and MariaDB statements, exactly")
class AttachedCatalogScanTest {

    private static final UUID REPO_ID = UUID.fromString("01234567-89ab-cdef-0123-456789abcdef");
    private static final String ALIAS = "aran_attach_0123456789abcdef0123456789abcdef";

    private static RelationalDatabaseRepository repo(String engine, @Nullable String password,
                                                     String schema) {
        return new RelationalDatabaseRepository(
                REPO_ID, UUID.randomUUID(), UUID.randomUUID(),
                "src", "", engine, "db-1.internal", 15432, "north_wind",
                "o'brien", password, schema, true);
    }

    @Test
    @DisplayName("Postgres: schema-qualified expression, then the secret and the read-only ATTACH with libpq's connect timeout")
    void postgres() {
        FederatedScan scan = new PostgresEngine()
                .federatedScan(repo("POSTGRESQL", "p'w \"x\"", "sa\"les"), "or\"ders").orElseThrow();

        assertThat(scan.extension()).isEqualTo("postgres");
        assertThat(scan.attachAlias()).isEqualTo(ALIAS);
        assertThat(scan.expression()).isEqualTo(ALIAS + ".\"sa\"\"les\".\"or\"\"ders\"");
        assertThat(scan.setupSql()).containsExactly(
                "INSTALL postgres",
                "LOAD postgres",
                "CREATE OR REPLACE TEMPORARY SECRET aran_pg_0123456789abcdef0123456789abcdef"
                        + " (TYPE postgres, HOST 'db-1.internal', PORT 15432,"
                        + " DATABASE 'north_wind', USER 'o''brien', PASSWORD 'p''w \"x\"')",
                // A source that does not answer fails after ten seconds instead of waiting for
                // the operating system's TCP retries.
                "ATTACH IF NOT EXISTS 'connect_timeout=10' AS " + ALIAS
                        + " (TYPE postgres, SECRET aran_pg_0123456789abcdef0123456789abcdef,"
                        + " READ_ONLY)");
    }

    @Test
    @DisplayName("Postgres: a null password is an empty literal, a blank schema reads public")
    void postgresNullPasswordBlankSchema() {
        FederatedScan scan = new PostgresEngine()
                .federatedScan(repo("POSTGRESQL", null, ""), "t").orElseThrow();

        assertThat(scan.expression()).isEqualTo(ALIAS + ".\"public\".\"t\"");
        assertThat(scan.setupSql().get(2)).isEqualTo(
                "CREATE OR REPLACE TEMPORARY SECRET aran_pg_0123456789abcdef0123456789abcdef"
                        + " (TYPE postgres, HOST 'db-1.internal', PORT 15432,"
                        + " DATABASE 'north_wind', USER 'o''brien', PASSWORD '')");
    }

    @Test
    @DisplayName("MySQL and MariaDB: the database is the schema, the pushdown setting comes first")
    void mysqlFamily() {
        for (MySqlEngine engine : new MySqlEngine[] {new MySqlEngine(), new MariaDbEngine()}) {
            FederatedScan scan = engine
                    .federatedScan(repo(engine.id(), "p'w \"x\"", "ignored"), "or\"ders")
                    .orElseThrow();

            assertThat(scan.extension()).isEqualTo("mysql");
            assertThat(scan.attachAlias()).isEqualTo(ALIAS);
            assertThat(scan.expression()).isEqualTo(ALIAS + ".\"north_wind\".\"or\"\"ders\"");
            assertThat(scan.setupSql()).as(engine.id()).containsExactly(
                    "INSTALL mysql",
                    "LOAD mysql",
                    "SET mysql_aggregate_pushdown_enabled=false",
                    "CREATE OR REPLACE TEMPORARY SECRET aran_mysql_0123456789abcdef0123456789abcdef"
                            + " (TYPE mysql, HOST 'db-1.internal', PORT 15432,"
                            + " DATABASE 'north_wind', USER 'o''brien', PASSWORD 'p''w \"x\"')",
                    "ATTACH IF NOT EXISTS '' AS " + ALIAS
                            + " (TYPE mysql, SECRET aran_mysql_0123456789abcdef0123456789abcdef,"
                            + " READ_ONLY)");
        }
    }

    @Test
    @DisplayName("MySQL: a null password is an empty literal")
    void mysqlNullPassword() {
        FederatedScan scan = new MySqlEngine()
                .federatedScan(repo("MYSQL", null, "public"), "t").orElseThrow();

        assertThat(scan.setupSql().get(3)).isEqualTo(
                "CREATE OR REPLACE TEMPORARY SECRET aran_mysql_0123456789abcdef0123456789abcdef"
                        + " (TYPE mysql, HOST 'db-1.internal', PORT 15432,"
                        + " DATABASE 'north_wind', USER 'o''brien', PASSWORD '')");
    }
}
