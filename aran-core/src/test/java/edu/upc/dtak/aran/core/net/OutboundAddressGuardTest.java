package edu.upc.dtak.aran.core.net;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatCode;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import edu.upc.dtak.aran.core.net.OutboundAddressGuard.BlockedHostException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Nested;
import org.junit.jupiter.api.Test;

/**
 * The guard's contract, pinned on IP literals so no test here needs DNS.
 *
 * <p>The two tiers are the point: link-local must be refused in every configuration because
 * that is where the cloud metadata endpoint lives, while loopback and RFC1918 must stay
 * reachable by default because that is where an on-prem deployment's databases actually are.
 */
class OutboundAddressGuardTest {

    private final OutboundAddressGuard permissive = new OutboundAddressGuard(false);
    private final OutboundAddressGuard restricted = new OutboundAddressGuard(true);

    @Nested
    @DisplayName("always blocked, whatever the configuration")
    class AlwaysBlocked {

        @Test
        @DisplayName("the cloud instance-metadata endpoint is refused by both policies")
        void metadataEndpointRefused() {
            // 169.254.169.254 returns IAM credentials on AWS, GCP and Azure. This is the single
            // address the guard exists for.
            assertThatThrownBy(() -> permissive.checkHost("169.254.169.254"))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("link-local");
            assertThatThrownBy(() -> restricted.checkHost("169.254.169.254"))
                    .isInstanceOf(BlockedHostException.class);
        }

        @Test
        @DisplayName("IPv6 link-local is refused too, not just the IPv4 form")
        void ipv6LinkLocalRefused() {
            assertThatThrownBy(() -> permissive.checkHost("fe80::1"))
                    .isInstanceOf(BlockedHostException.class);
        }

        @Test
        @DisplayName("the wildcard address is refused")
        void wildcardRefused() {
            assertThatThrownBy(() -> permissive.checkHost("0.0.0.0"))
                    .isInstanceOf(BlockedHostException.class);
        }

        @Test
        @DisplayName("a multicast address is refused")
        void multicastRefused() {
            assertThatThrownBy(() -> permissive.checkHost("224.0.0.1"))
                    .isInstanceOf(BlockedHostException.class);
        }
    }

    @Nested
    @DisplayName("private ranges follow the configuration")
    class PrivateRanges {

        @Test
        @DisplayName("loopback is allowed by default — local dev and the e2e stack probe it")
        void loopbackAllowedByDefault() {
            assertThatCode(() -> permissive.checkHost("127.0.0.1")).doesNotThrowAnyException();
        }

        @Test
        @DisplayName("RFC1918 is allowed by default — this is where on-prem databases live")
        void rfc1918AllowedByDefault() {
            assertThatCode(() -> permissive.checkHost("10.1.2.3")).doesNotThrowAnyException();
            assertThatCode(() -> permissive.checkHost("192.168.1.10")).doesNotThrowAnyException();
            // Compose networks land here, which is what the e2e stack uses.
            assertThatCode(() -> permissive.checkHost("172.18.0.5")).doesNotThrowAnyException();
        }

        @Test
        @DisplayName("the restricted policy refuses loopback and RFC1918")
        void restrictedRefusesPrivate() {
            assertThatThrownBy(() -> restricted.checkHost("127.0.0.1"))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("private or loopback");
            assertThatThrownBy(() -> restricted.checkHost("10.1.2.3"))
                    .isInstanceOf(BlockedHostException.class);
        }

        @Test
        @DisplayName("the restricted policy refuses IPv6 unique-local (fc00::/7)")
        void restrictedRefusesUniqueLocal() {
            // The JDK has no predicate for fc00::/7, so this is checked by prefix — both halves
            // of the /7 must be caught.
            assertThatThrownBy(() -> restricted.checkHost("fc00::1"))
                    .isInstanceOf(BlockedHostException.class);
            assertThatThrownBy(() -> restricted.checkHost("fd12:3456::1"))
                    .isInstanceOf(BlockedHostException.class);
        }
    }

    @Nested
    @DisplayName("Aran's own services, refused whatever the private-network setting")
    class OwnServices {

        private final OutboundAddressGuard guard = new OutboundAddressGuard(false, java.util.List.of(
                new OutboundAddressGuard.Endpoint("127.0.0.1", 5432),
                new OutboundAddressGuard.Endpoint("no-such-aran-service.invalid", 8085)));

        @Test
        @DisplayName("the metadata database's host and port are refused with the private-network block off")
        void sameHostAndPortRefused() {
            assertThatThrownBy(() -> guard.checkHost("127.0.0.1", 5432))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessage("'127.0.0.1:5432' is one of Aran's own services and cannot be used "
                            + "as a data source.");
            assertThatThrownBy(() -> guard.checkHostIfResolvable("127.0.0.1", 5432))
                    .isInstanceOf(BlockedHostException.class);
        }

        @Test
        @DisplayName("the same host on another port is an ordinary source")
        void sameHostOtherPortAllowed() {
            assertThatCode(() -> guard.checkHost("127.0.0.1", 5434)).doesNotThrowAnyException();
        }

        @Test
        @DisplayName("another name for the same address is refused, and the message names it as given")
        void nameResolvingToTheSameAddressRefused() {
            assertThatThrownBy(() -> guard.checkHost("localhost", 5432))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageStartingWith("'localhost:5432'")
                    .hasMessageNotContaining("127.0.0.1");
        }

        @Test
        @DisplayName("an own service whose host does not resolve is skipped, not a refusal of everything")
        void unresolvableOwnHostIgnored() {
            assertThatCode(() -> guard.checkHost("127.0.0.1", 8085)).doesNotThrowAnyException();
        }

        @Test
        @DisplayName("a URI is screened on its own port, or its scheme's default when it names none")
        void uriPortOrSchemeDefault() {
            OutboundAddressGuard web = new OutboundAddressGuard(false, java.util.List.of(
                    new OutboundAddressGuard.Endpoint("127.0.0.1", 80)));
            assertThatThrownBy(() -> web.checkUri("http://127.0.0.1/v1/config"))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("one of Aran's own services");
            assertThatCode(() -> web.checkUri("https://127.0.0.1/v1/config")).doesNotThrowAnyException();
            assertThat(OutboundAddressGuard.portOf("jdbc:postgresql://postgres/aran")).isEqualTo(5432);
            assertThat(OutboundAddressGuard.portOf("mongodb://10.0.0.4")).isEqualTo(-1);
        }

        @Test
        @DisplayName("a repository is screened on every target it dials, port included")
        void repositoryScreened() {
            var ownDatabase = new edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository(
                    java.util.UUID.randomUUID(), java.util.UUID.randomUUID(), java.util.UUID.randomUUID(),
                    "metadata", "", "POSTGRESQL", "localhost", 5432, "aran", "u", "p", "public", true);
            assertThatThrownBy(() -> guard.checkRepository(ownDatabase))
                    .isInstanceOf(BlockedHostException.class);
            assertThatThrownBy(() -> guard.checkRepositoryIfResolvable(ownDatabase))
                    .isInstanceOf(BlockedHostException.class);
        }
    }

    @Nested
    @DisplayName("input handling")
    class InputHandling {

        @Test
        @DisplayName("a blank or absent host is refused rather than passed to the driver")
        void blankRefused() {
            assertThatThrownBy(() -> permissive.checkHost(null)).isInstanceOf(BlockedHostException.class);
            assertThatThrownBy(() -> permissive.checkHost("   ")).isInstanceOf(BlockedHostException.class);
        }

        @Test
        @DisplayName("a bracketed IPv6 literal from a URI authority is unwrapped before resolving")
        void bracketedIpv6Unwrapped() {
            assertThatThrownBy(() -> permissive.checkHost("[fe80::1]"))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("link-local");
        }

        @Test
        @DisplayName("checkUri screens the URI's host, metadata endpoint included")
        void checkUriScreensHost() {
            assertThatThrownBy(() -> permissive.checkUri("http://169.254.169.254/latest/meta-data/"))
                    .isInstanceOf(BlockedHostException.class);
            assertThatCode(() -> permissive.checkUri("mongodb://10.0.0.4:27017"))
                    .doesNotThrowAnyException();
        }

        @Test
        @DisplayName("a URI with no host component is refused, so a hostless scheme cannot slip past")
        void hostlessUriRefused() {
            assertThatThrownBy(() -> permissive.checkUri("file:///etc/passwd"))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("no host");
        }

        @Test
        @DisplayName("an unresolvable host is refused, not passed through as a distinct outcome")
        void unresolvableRefused() {
            assertThatThrownBy(() ->
                    permissive.checkHost("no-such-host.invalid"))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("does not resolve");
        }
    }

    @Nested
    @DisplayName("numeric host spellings that resolvers disagree on")
    class NumericSpellings {

        private final OutboundAddressGuard guard = new OutboundAddressGuard(false, java.util.List.of(
                new OutboundAddressGuard.Endpoint("127.0.0.1", 5432)));

        @org.junit.jupiter.params.ParameterizedTest(name = "{0}")
        @org.junit.jupiter.params.provider.ValueSource(strings = {
                "0177.0.0.1", "012.0.0.5", "0254.022.0.02", "0x7f.0.0.1", "0X7F.0.0.1",
                "2130706433", "127.1", "127.0.1", "127.0.0.1.", "00.0.0.0"})
        @DisplayName("a non-canonical IPv4 spelling is refused before it is resolved")
        void nonCanonicalRefused(String host) {
            // The JVM reads 0177.0.0.1 as decimal 177.0.0.1; libc, and so every driver that is not
            // the JVM, reads it as octal 127.0.0.1. Screening the JVM's reading would let the other
            // one through, so neither is trusted.
            assertThatThrownBy(() -> guard.checkHost(host, 5432))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("dotted-decimal");
            assertThatThrownBy(() -> guard.checkHostIfResolvable(host, 5432))
                    .isInstanceOf(BlockedHostException.class);
            assertThatThrownBy(() -> guard.checkUri("http://" + host + ":3030/"))
                    .isInstanceOf(BlockedHostException.class);
        }

        @org.junit.jupiter.params.ParameterizedTest(name = "{0}")
        @org.junit.jupiter.params.provider.ValueSource(strings = {
                "10.0.0.5", "192.168.1.200", "8.8.8.8", "100.0.0.0"})
        @DisplayName("a canonical dotted-decimal address is screened as usual")
        void canonicalAllowed(String host) {
            assertThatCode(() -> guard.checkHostIfResolvable(host, 5432)).doesNotThrowAnyException();
        }
    }

    @Nested
    @DisplayName("a location an Iceberg catalog names")
    class IcebergLocations {

        private final OutboundAddressGuard allowingLocal =
                new OutboundAddressGuard(false, java.util.List.of(), true);

        @org.junit.jupiter.params.ParameterizedTest
        @org.junit.jupiter.params.provider.ValueSource(strings = {
                "s3://lake/db/people/metadata/v1.metadata.json",
                "s3a://lake/db/people/metadata/v1.metadata.json",
                "S3://lake/m.json",
                "http://127.0.0.1:8181/api/iceberg/files/p/s/m.json",
                "https://93.184.216.34/m.json"})
        @DisplayName("an object-store or http(s) location is accepted")
        void remoteAccepted(String location) {
            assertThatCode(() -> permissive.checkIcebergLocation("db.people", location))
                    .doesNotThrowAnyException();
        }

        @org.junit.jupiter.params.ParameterizedTest
        @org.junit.jupiter.params.provider.CsvSource({
                "file:///etc/aran/secret/v1.metadata.json, 'file'",
                "file:/etc/aran/secret/v1.metadata.json, 'file'",
                "/etc/aran/secret/v1.metadata.json, a local path",
                "warehouse/secret/v1.metadata.json, a local path",
                "gs://bucket/secret/v1.metadata.json, 'gs'",
                "ftp://files.example/secret/v1.metadata.json, 'ftp'"})
        @DisplayName("a local file or another scheme is refused, naming the table and the scheme but not the path")
        void localAndOtherSchemesRefused(String location, String named) {
            assertThatThrownBy(() -> permissive.checkIcebergLocation("db.people", location))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("'db.people'")
                    .hasMessageContaining(named)
                    .hasMessageContaining("s3://, s3a://, http:// or https://")
                    .hasMessageNotContaining("secret");
        }

        @org.junit.jupiter.params.ParameterizedTest
        @org.junit.jupiter.params.provider.CsvSource({
                "s3:/etc/aran/v1.metadata.json, 's3'",
                "s3:../aran/v1.metadata.json, 's3'",
                "S3A:etc/aran/v1.metadata.json, 's3a'",
                "http:/etc/aran/v1.metadata.json, 'http'"})
        @DisplayName("a scheme without its // is refused: DuckDB reads s3:/x as a path under its working directory")
        void schemeWithoutAuthorityRefused(String location, String named) {
            for (OutboundAddressGuard guard : new OutboundAddressGuard[] {permissive, allowingLocal}) {
                assertThatThrownBy(() -> guard.checkIcebergLocation("db.people", location))
                        .isInstanceOf(BlockedHostException.class)
                        .hasMessageContaining(named)
                        .hasMessageContaining("s3://, s3a://, http:// or https://");
            }
        }

        @org.junit.jupiter.params.ParameterizedTest
        @org.junit.jupiter.params.provider.ValueSource(strings = {
                "s3://lake/db/people/../payroll/metadata/v1.metadata.json",
                "https://files.example/db/people/%2e%2e/payroll/v1.metadata.json",
                "https://files.example/db/people/%2E./payroll/v1.metadata.json",
                "http://files.example/db/people/./v1.metadata.json",
                "file:///tmp/warehouse/db/../../etc/v1.metadata.json"})
        @DisplayName("a dot segment is refused: the lockdown matches a prefix as written and the read normalises it away")
        void dotSegmentsRefused(String location) {
            for (OutboundAddressGuard guard : new OutboundAddressGuard[] {permissive, allowingLocal}) {
                assertThatThrownBy(() -> guard.checkIcebergLocation("db.people", location))
                        .isInstanceOf(BlockedHostException.class)
                        .hasMessageContaining("'db.people'")
                        .hasMessageContaining("'.' or '..'")
                        .hasMessageNotContaining("payroll");
            }
        }

        @Test
        @DisplayName("a dot inside a name is not a dot segment")
        void dotsInNamesAccepted() {
            assertThatCode(() -> permissive.checkIcebergLocation("db.people",
                    "s3://lake/db.people/..data/v1.metadata.json")).doesNotThrowAnyException();
        }

        @Test
        @DisplayName("an http(s) location still goes through the host screen")
        void httpHostScreened() {
            assertThatThrownBy(() -> permissive.checkIcebergLocation("db.people",
                    "http://169.254.169.254/latest/m.json"))
                    .isInstanceOf(BlockedHostException.class)
                    .hasMessageContaining("link-local");
        }

        @Test
        @DisplayName("every location the table's metadata names is screened, not only the metadata file")
        void tableLocationsScreened() {
            String metadata = "s3://lake/db/people/metadata/v1.metadata.json";
            edu.upc.dtak.aran.core.domain.IcebergCatalogClient.IcebergTable clean = table(metadata,
                    java.util.List.of("s3://lake/db/people"), java.util.List.of("s3://lake/db/people/metadata/snap-1.avro"));
            assertThatCode(() -> permissive.checkIcebergTable("db.people", clean)).doesNotThrowAnyException();

            assertThatThrownBy(() -> permissive.checkIcebergTable("db.people", table(metadata,
                    java.util.List.of("file:///etc/aran"), java.util.List.of())))
                    .isInstanceOf(BlockedHostException.class).hasMessageContaining("'file'");
            assertThatThrownBy(() -> permissive.checkIcebergTable("db.people", table(metadata,
                    java.util.List.of("s3://lake/db/people"), java.util.List.of("/etc/aran/snap-1.avro"))))
                    .isInstanceOf(BlockedHostException.class).hasMessageContaining("a local path");
            assertThatThrownBy(() -> permissive.checkIcebergTable("db.people", table(metadata,
                    java.util.List.of("http://169.254.169.254/db/people"), java.util.List.of())))
                    .isInstanceOf(BlockedHostException.class).hasMessageContaining("link-local");
        }

        private static edu.upc.dtak.aran.core.domain.IcebergCatalogClient.IcebergTable table(
                String metadata, java.util.List<String> directories, java.util.List<String> manifestLists) {
            return new edu.upc.dtak.aran.core.domain.IcebergCatalogClient.IcebergTable(
                    metadata, java.util.List.of(), directories, manifestLists);
        }

        @Test
        @DisplayName("the development setting accepts a local location and nothing else it would refuse")
        void developmentSettingAllowsLocal() {
            assertThatCode(() -> allowingLocal.checkIcebergLocation("db.people",
                    "file:///tmp/warehouse/db/people/metadata/v1.metadata.json"))
                    .doesNotThrowAnyException();
            assertThatCode(() -> allowingLocal.checkIcebergLocation("db.people",
                    "/tmp/warehouse/db/people/metadata/v1.metadata.json"))
                    .doesNotThrowAnyException();
            assertThatThrownBy(() -> allowingLocal.checkIcebergLocation("db.people",
                    "gs://bucket/m.json")).isInstanceOf(BlockedHostException.class);
            assertThatThrownBy(() -> allowingLocal.checkIcebergLocation("db.people",
                    "http://169.254.169.254/m.json")).isInstanceOf(BlockedHostException.class);
        }
    }

    @Nested
    @DisplayName("a repository's refusal names the rule and the field it screened")
    class RefusalReasons {

        private static final java.util.UUID ID = java.util.UUID.randomUUID();

        private static Object reasonAndField(Runnable check) {
            try {
                check.run();
            } catch (BlockedHostException e) {
                return e.reason() + " " + e.field();
            }
            return "passed";
        }

        @Test
        @DisplayName("each rule is told apart, on the field the target came from")
        void eachRuleOnItsField() {
            OutboundAddressGuard own = new OutboundAddressGuard(false, java.util.List.of(
                    new OutboundAddressGuard.Endpoint("127.0.0.1", 5432)));
            assertThat(reasonAndField(() -> permissive.checkRepository(iceberg("file:///etc/passwd", ""))))
                    .isEqualTo("BAD_URI catalogUri");
            assertThat(reasonAndField(() -> permissive.checkRepository(relational("no-such-host.invalid", 5432))))
                    .isEqualTo("UNRESOLVED host");
            assertThat(reasonAndField(() -> permissive.checkRepository(relational("0177.0.0.1", 5432))))
                    .isEqualTo("NUMERIC_FORM host");
            assertThat(reasonAndField(() -> permissive.checkRepository(relational("169.254.169.254", 5432))))
                    .isEqualTo("BLOCKED_RANGE host");
            assertThat(reasonAndField(() -> restricted.checkRepository(relational("10.0.0.4", 5432))))
                    .isEqualTo("PRIVATE_RANGE host");
            assertThat(reasonAndField(() -> own.checkRepository(relational("127.0.0.1", 5432))))
                    .isEqualTo("OWN_SERVICE host");
            assertThat(reasonAndField(() -> permissive.checkRepository(objectStorage("file:///etc/passwd"))))
                    .isEqualTo("BAD_URI endpoint");
            assertThat(reasonAndField(() -> permissive.checkRepository(iceberg("http://169.254.169.254/c", ""))))
                    .isEqualTo("BLOCKED_RANGE catalogUri");
            assertThat(reasonAndField(() -> permissive.checkRepository(
                    iceberg("http://10.0.0.4/c", "http://no-such-host.invalid:9000"))))
                    .isEqualTo("UNRESOLVED endpoint");
        }

        @Test
        @DisplayName("the message a refusal carries is the one it carried before it named a field")
        void messageUnchanged() {
            assertThatThrownBy(() -> permissive.checkRepository(relational("169.254.169.254", 5432)))
                    .hasMessage("Host '169.254.169.254' resolves to a link-local, wildcard or multicast "
                            + "address, which Aran never connects to");
        }

        private static edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository relational(String host, int port) {
            return new edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository(ID, ID, ID, "r", "",
                    "POSTGRESQL", host, port, "db", "u", "p", "public", false);
        }

        private static edu.upc.dtak.aran.core.domain.ObjectStorageRepository objectStorage(String endpoint) {
            return new edu.upc.dtak.aran.core.domain.ObjectStorageRepository(ID, ID, ID, "s", "", "CUSTOM",
                    endpoint, "b", "ak", "sk", "us-east-1");
        }

        private static edu.upc.dtak.aran.core.domain.IcebergRestRepository iceberg(String catalogUri, String endpoint) {
            return new edu.upc.dtak.aran.core.domain.IcebergRestRepository(ID, ID, ID, "i", "", catalogUri, "", "",
                    "S3", endpoint, "", "", "");
        }
    }
}
