package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import java.time.Duration;
import java.util.Properties;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("JdbcDriverRegistry — the one JDBC URL and credential builder")
class JdbcDriverRegistryTest {

    private static String url(String engine) {
        return JdbcDriverRegistry.get(engine).orElseThrow().url("db.example.org", 1433, "sales");
    }

    @Test
    @DisplayName("a path-style template takes host, port and database in place")
    void pathStyle() {
        assertThat(url("POSTGRESQL")).isEqualTo("jdbc:postgresql://db.example.org:1433/sales");
        assertThat(url("MYSQL")).isEqualTo("jdbc:mysql://db.example.org:1433/sales");
    }

    @Test
    @DisplayName("SQL Server's template names the database as a property and keeps encrypt=false")
    void sqlServer() {
        assertThat(url("SQLSERVER"))
                .isEqualTo("jdbc:sqlserver://db.example.org:1433;databaseName=sales;encrypt=false");
    }

    @Test
    @DisplayName("Phoenix's template has no database, so the database is dropped")
    void phoenixHasNoDatabase() {
        assertThat(url("HBASE")).isEqualTo("jdbc:phoenix:thin:url=http://db.example.org:1433");
    }

    @Test
    @DisplayName("credentials set user and password, and leave an absent one unset")
    void credentials() {
        Properties both = JdbcDriverRegistry.credentials("reader", "s3cret");
        assertThat(both).containsEntry("user", "reader").containsEntry("password", "s3cret").hasSize(2);

        Properties userOnly = JdbcDriverRegistry.credentials("reader", null);
        assertThat(userOnly).containsEntry("user", "reader").doesNotContainKey("password");

        assertThat(JdbcDriverRegistry.credentials(null, null)).isEmpty();
    }

    private static Properties props(String engine, Duration socketTimeout) {
        return JdbcDriverRegistry.connectionProperties(engine, "reader", "s3cret", socketTimeout);
    }

    @Test
    @DisplayName("PostgreSQL's timeouts are written in seconds, the unit PgJDBC reads them in")
    void postgresTimeoutsInSeconds() {
        assertThat(props("POSTGRESQL", Duration.ofSeconds(60)))
                .containsEntry("user", "reader").containsEntry("password", "s3cret")
                .containsEntry("connectTimeout", "10")
                .containsEntry("socketTimeout", "60");
    }

    @Test
    @DisplayName("MySQL's and MariaDB's timeouts are written in milliseconds, the unit their drivers read")
    void mysqlAndMariaDbTimeoutsInMilliseconds() {
        for (String engine : new String[] {"MYSQL", "mariadb"}) {
            assertThat(props(engine, Duration.ofSeconds(60)))
                    .as(engine)
                    .containsEntry("user", "reader")
                    .containsEntry("connectTimeout", "10000")
                    .containsEntry("socketTimeout", "60000");
        }
    }

    @Test
    @DisplayName("without a socket timeout (a bulk extract) only the connect timeout is set")
    void connectOnlyForExtract() {
        assertThat(props("POSTGRESQL", null))
                .containsEntry("connectTimeout", "10")
                .doesNotContainKey("socketTimeout");
    }

    @Test
    @DisplayName("an engine whose timeout properties are unchecked gets its credentials only, never a guess")
    void uncheckedEnginesGetCredentialsOnly() {
        for (String engine : new String[] {"ORACLE", "SQLSERVER", "HBASE", null}) {
            assertThat(props(engine, Duration.ofSeconds(60)))
                    .as(String.valueOf(engine))
                    .containsOnlyKeys("user", "password");
        }
    }
}
