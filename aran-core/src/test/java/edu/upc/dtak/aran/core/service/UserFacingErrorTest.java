package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.licensing.LicenseExpiredException;
import edu.upc.dtak.aran.core.licensing.LicenseLimitExceededException;
import edu.upc.dtak.aran.core.licensing.LicenseRequiredException;
import edu.upc.dtak.aran.core.net.OutboundAddressGuard;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.util.stream.Stream;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.slf4j.MDC;

@DisplayName("What a client may read of an exception an operation threw")
class UserFacingErrorTest {

    private static final String INTERNAL = "/var/lib/aran/tmp/q-7.parquet: Cannot invoke \"String.length()\"";

    @AfterEach
    void clearTrace() {
        MDC.remove(RequestTrace.CORRELATION_ID_KEY);
    }

    @Test
    @DisplayName("an exception nobody meant for a user is the generic failure: no text of its own, the reference to quote")
    void unplannedExceptionIsGeneric() {
        MDC.put(RequestTrace.CORRELATION_ID_KEY, "corr-42");

        UserFacingError error = UserFacingError.of(new NullPointerException(INTERNAL));

        assertThat(error.code()).isEqualTo("OPERATOR_EXECUTION_FAILURE");
        assertThat(error.isServerFault()).isTrue();
        assertThat(error.message())
                .startsWith("The operation failed on the server.")
                .contains("Trying again may work")
                .contains("corr-42")
                .doesNotContain("String.length")
                .doesNotContain("/var/lib");
    }

    @Test
    @DisplayName("an exception wrapping an on-purpose one is still unplanned: only the thrown type speaks")
    void wrappedRefusalIsGeneric() {
        UserFacingError error = UserFacingError.of(
                new IllegalStateException(INTERNAL, new IllegalArgumentException("inner")));

        assertThat(error.code()).isEqualTo("OPERATOR_EXECUTION_FAILURE");
        assertThat(error.message()).doesNotContain("inner").doesNotContain("/var/lib");
    }

    @Test
    @DisplayName("the JDK's refusal of a path string is not a caller's refusal: it quotes the server's path")
    void invalidPathIsGeneric() {
        UserFacingError error = UserFacingError.of(
                new java.nio.file.InvalidPathException("/var/lib/aran/\0", "Nul character not allowed"));

        assertThat(error.code()).isEqualTo("OPERATOR_EXECUTION_FAILURE");
        assertThat(error.message()).doesNotContain("/var/lib");
    }

    static java.util.stream.Stream<IllegalArgumentException> librarySubclasses() {
        return java.util.stream.Stream.of(
                new NumberFormatException("Cannot parse null string: null"),
                new java.util.regex.PatternSyntaxException("Unclosed group", "(a", 2),
                new java.nio.charset.UnsupportedCharsetException("x-internal"));
    }

    @ParameterizedTest
    @MethodSource("librarySubclasses")
    @DisplayName("a JDK or library subclass of IllegalArgumentException is the server's fault, not a refused parameter")
    void librarySubclassIsGeneric(IllegalArgumentException thrown) {
        UserFacingError error = UserFacingError.of(thrown);

        assertThat(error.code()).isEqualTo("OPERATOR_EXECUTION_FAILURE");
        assertThat(error.message()).doesNotContain(thrown.getMessage());
        assertThat(error.isServerFault()).isTrue();
    }

    @Test
    @DisplayName("with no request bound, the generic sentence still says what to do, with no empty reference")
    void genericWithoutCorrelationId() {
        UserFacingError error = UserFacingError.of(new IllegalStateException(INTERNAL));

        assertThat(error.message()).startsWith("The operation failed on the server.")
                .doesNotContain("null").doesNotContain("reference:");
    }

    static Stream<Arguments> onPurpose() {
        return Stream.of(
                Arguments.of(new JobFailureException("BOOTSTRAP_FAILED", "The file has no header row."),
                        "BOOTSTRAP_FAILED"),
                Arguments.of(new ConflictException("VERSION_CONFLICT", "Someone saved this first."),
                        "VERSION_CONFLICT"),
                Arguments.of(new QueryFailedException("INVALID_OQL", "Unknown class 'Paper'."), "INVALID_OQL"),
                Arguments.of(new PreviewFailedException("The driver refused the table."), "PREVIEW_FAILED"),
                Arguments.of(new UnsupportedImportSourceException("HBase is not offered."),
                        "UNSUPPORTED_IMPORT_SOURCE"),
                Arguments.of(new ProductOriginException("That worksheet is not saved."), "ORIGIN_NOT_SAVED"),
                Arguments.of(new ProjectRoleRequiredException("You need the editor role."),
                        "PROJECT_ROLE_REQUIRED"),
                Arguments.of(new AccessDeniedException("Owners only."), "ACCESS_DENIED"),
                Arguments.of(new ResourceNotFoundException("Dataset not found."), "NOT_FOUND"),
                Arguments.of(new OutboundAddressGuard.BlockedHostException("That host is link-local."),
                        "OUTBOUND_TARGET_REFUSED"),
                Arguments.of(new LicenseRequiredException("No license on file."), "LICENSE_REQUIRED"),
                Arguments.of(new LicenseExpiredException("The license expired.", null, null), "LICENSE_EXPIRED"),
                Arguments.of(new LicenseLimitExceededException("maxProjects", 3, 3), "LICENSE_LIMIT_EXCEEDED"),
                Arguments.of(new IllegalArgumentException("'sourceDatasetIds' is required."), "INVALID_PARAMETER"));
    }

    @ParameterizedTest(name = "{1}")
    @MethodSource("onPurpose")
    @DisplayName("an exception thrown on purpose keeps its own sentence, under its own code")
    void onPurposeKeepsItsText(RuntimeException thrown, String code) {
        UserFacingError error = UserFacingError.of(thrown);

        assertThat(error.code()).isEqualTo(code);
        assertThat(error.message()).isEqualTo(thrown.getMessage());
        assertThat(error.isServerFault()).isFalse();
    }

    @Test
    @DisplayName("an outage anywhere in the chain is the outage, in the words that name no address")
    void outageIsTheOutage() {
        UserFacingError error = UserFacingError.of(new IllegalStateException("wrapped",
                new DependencyUnavailableException(DependencyUnavailableException.Component.LAKE,
                        "Lake request to http://lake.internal failed", null)));

        assertThat(error.code()).isEqualTo("DEPENDENCY_UNAVAILABLE");
        assertThat(error.message()).startsWith("The lake storage service is not reachable");
        assertThat(error.isServerFault()).isFalse();
    }
}
