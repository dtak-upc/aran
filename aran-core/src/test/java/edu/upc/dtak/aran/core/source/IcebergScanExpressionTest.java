package edu.upc.dtak.aran.core.source;

import edu.upc.dtak.aran.core.domain.IcebergCatalogClient;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class IcebergScanExpressionTest {

    @Test
    @DisplayName("emits iceberg_scan over the metadata location, SQL-escaped")
    void emitsScan() {
        assertThat(IcebergScanExpression.forMetadataLocation(
                "s3://lake/warehouse/db/t/metadata/00001.metadata.json"))
                .isEqualTo("iceberg_scan('s3://lake/warehouse/db/t/metadata/00001.metadata.json')");
        // A quote in a location must not be able to close the literal — same rule as every other
        // resolver-built read expression.
        assertThat(IcebergScanExpression.forMetadataLocation("s3://b/it's.json"))
                .isEqualTo("iceberg_scan('s3://b/it''s.json')");
    }

    @Test
    @DisplayName("a blank metadata location is refused, not turned into iceberg_scan('')")
    void blankLocationRefused() {
        assertThatThrownBy(() -> IcebergScanExpression.forMetadataLocation(" "))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("a table's read prefixes are its metadata directory and its named directories, each closed with a slash, S3 in both spellings")
    void readPrefixes() {
        IcebergCatalogClient.IcebergTable table = new IcebergCatalogClient.IcebergTable(
                "s3://lake/db/t/metadata/00001.metadata.json", List.of(),
                List.of("s3a://lake/db/t", "s3://lake/db/t/metadata/", "https://files.example/t/data"),
                List.of());

        assertThat(IcebergScanExpression.readPrefixes(table)).containsExactly(
                "s3://lake/db/t/metadata/", "s3a://lake/db/t/metadata/",
                "s3a://lake/db/t/", "s3://lake/db/t/",
                "https://files.example/t/data/");
    }

    @Test
    @DisplayName("only DuckDB's refusal of a remote file gains the sentence about the table's own location")
    void explainRefusedRead() {
        String refused = "IO Error: Cannot access file \"http://other.example/data/x.parquet\" - file"
                + " system operations are disabled by configuration";
        assertThat(IcebergScanExpression.explainRefusedRead(refused))
                .startsWith(refused)
                .endsWith("cannot be read.")
                .contains("only under the table's own location");

        String local = "Cannot access file \"/etc/passwd\" - file system operations are disabled by"
                + " configuration";
        assertThat(IcebergScanExpression.explainRefusedRead(local)).isEqualTo(local);
        assertThat(IcebergScanExpression.explainRefusedRead("Binder Error: no column x"))
                .isEqualTo("Binder Error: no column x");
    }

    @Test
    @DisplayName("s3Scope is the bucket prefix for s3/s3a locations and null for anything else")
    void s3Scope() {
        assertThat(IcebergScanExpression.s3Scope("s3://lake/db/t/metadata/m.json"))
                .isEqualTo("s3://lake");
        assertThat(IcebergScanExpression.s3Scope("s3a://lake/db/t/metadata/m.json"))
                .isEqualTo("s3://lake");
        // An http(s) location (another Aran's produce surface) has no S3 secret to scope.
        assertThat(IcebergScanExpression.s3Scope("https://aran.example/api/iceberg/files/x.json"))
                .isNull();
        assertThat(IcebergScanExpression.s3Scope("s3://")).isNull();
    }

    @Test
    @DisplayName("needsBearer: an http(s) location with a non-blank catalog token, and nothing else")
    void needsBearer() {
        assertThat(IcebergScanExpression.needsBearer("http://aran.example/f/m.json", "tok")).isTrue();
        assertThat(IcebergScanExpression.needsBearer("https://aran.example/f/m.json", "tok")).isTrue();
        assertThat(IcebergScanExpression.needsBearer("https://aran.example/f/m.json", " ")).isFalse();
        assertThat(IcebergScanExpression.needsBearer("https://aran.example/f/m.json", null)).isFalse();
        // An s3 location authenticates through its S3 secret; the catalog token stays with the
        // catalog's own HTTP calls.
        assertThat(IcebergScanExpression.needsBearer("s3://lake/db/t/m.json", "tok")).isFalse();
    }

    @Test
    @DisplayName("httpScope: the metadata location's origin as written, closed by a slash; no host, no scope")
    void httpScope() {
        assertThat(IcebergScanExpression.httpScope("http://aran.example:8080/api/iceberg/files/p/m.json"))
                .isEqualTo("http://aran.example:8080/");
        assertThat(IcebergScanExpression.httpScope("https://aran.example/api/iceberg/files/p/m.json"))
                .isEqualTo("https://aran.example/");
        assertThatThrownBy(() -> IcebergScanExpression.httpScope("http:///m.json"))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("DuckDB hands the scoped bearer secret to the catalog's origin and to no other host")
    void scopedSecretReachesOnlyItsOrigin() throws Exception {
        try (java.sql.Connection conn = edu.upc.dtak.aran.core.util.DuckDbSession.open();
             java.sql.Statement stmt = conn.createStatement()) {
            try {
                stmt.execute("LOAD httpfs");
            } catch (java.sql.SQLException unavailable) {
                try {
                    stmt.execute("INSTALL httpfs");
                    stmt.execute("LOAD httpfs");
                } catch (java.sql.SQLException stillUnavailable) {
                    org.junit.jupiter.api.Assumptions.abort("httpfs cannot be loaded here");
                }
            }
            String location = "http://files.example:8080/api/iceberg/files/p/s/metadata/v1.metadata.json";
            stmt.execute(DuckDbHttpSecret.createSecretSql("aran_ice_http_test", "placeholder",
                    IcebergScanExpression.httpScope(location)));

            assertThat(secretFor(stmt, "http://files.example:8080/api/iceberg/files/p/s/data/0.parquet"))
                    .isEqualTo("aran_ice_http_test");
            for (String elsewhere : java.util.List.of(
                    "http://collector.example/steal.parquet",
                    "http://files.example:80801/data.parquet",
                    "http://files.example:8080.collector.example/data.parquet",
                    "https://files.example:8080/data.parquet")) {
                assertThat(secretFor(stmt, elsewhere)).as(elsewhere).isNull();
            }
        }
    }

    private static @org.jspecify.annotations.Nullable String secretFor(java.sql.Statement stmt, String url)
            throws java.sql.SQLException {
        try (java.sql.ResultSet rs = stmt.executeQuery(
                "SELECT name FROM which_secret('" + url + "', 'http')")) {
            return rs.next() ? rs.getString(1) : null;
        }
    }

    @Test
    @DisplayName("the manifest check refuses a table whose manifest answers 404, naming the table and the file, with no statement echo")
    void manifestCheckRefusesAnUnreadableManifest() throws Exception {
        java.nio.file.Path served = java.nio.file.Files.createTempDirectory("aran-manifest-check-");
        com.sun.net.httpserver.HttpServer server = edu.upc.dtak.aran.core.testing.IcebergFixtureServer
                .serve(served, java.util.Set.of(edu.upc.dtak.aran.core.testing.IcebergFixtureServer.manifestName()),
                        new java.util.concurrent.ConcurrentHashMap<>());
        try (java.sql.Connection conn = edu.upc.dtak.aran.core.util.DuckDbSession.open();
             java.sql.Statement stmt = conn.createStatement()) {
            org.junit.jupiter.api.Assumptions.assumeTrue(
                    edu.upc.dtak.aran.core.testing.IcebergFixtureServer.hasFixtureLength(server), "a five-digit port");
            try {
                stmt.execute("INSTALL httpfs");
                stmt.execute("LOAD httpfs");
                stmt.execute("INSTALL iceberg");
                stmt.execute("LOAD iceberg");
            } catch (java.sql.SQLException unavailable) {
                org.junit.jupiter.api.Assumptions.abort("httpfs/iceberg cannot be loaded here");
            }
            String base = edu.upc.dtak.aran.core.testing.IcebergFixtureServer.base(server);
            edu.upc.dtak.aran.core.testing.IcebergFixtureServer.publish(served, base, base);
            String location = base + "metadata/v1.metadata.json";

            assertThatThrownBy(() -> IcebergScanExpression.checkManifestsReadable(sql -> {
                try (java.sql.ResultSet row = stmt.executeQuery(sql)) {
                    row.next();
                }
            }, "db.people", location))
                    .isInstanceOf(IllegalStateException.class)
                    .hasMessageStartingWith("Iceberg table 'db.people' cannot be read: its metadata or"
                            + " manifests could not be read, so the table was not scanned. HTTP Error:")
                    .hasMessageContaining(edu.upc.dtak.aran.core.testing.IcebergFixtureServer.manifestName())
                    .hasMessageContaining("404")
                    .hasMessageNotContaining("LINE 1")
                    .hasMessageNotContaining("pending query result");
        } finally {
            server.stop(0);
        }
    }

    @Test
    @DisplayName("a refused read is explained once, however many times its message is relayed")
    void refusedReadExplainedOnce() {
        String refused = "Permission Error: Cannot access file \"http://elsewhere:8080/m.avro\""
                + " - file system operations are disabled by configuration";

        String once = IcebergScanExpression.explainRefusedRead(refused);

        assertThat(once).isNotEqualTo(refused).contains("only under the table's own location");
        assertThat(IcebergScanExpression.explainRefusedRead("prefix: " + once)).isEqualTo("prefix: " + once);
    }
}
