package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import edu.upc.dtak.aran.core.testing.LogCapture;
import edu.upc.dtak.aran.core.service.PromoteConflictException;
import edu.upc.dtak.aran.core.domain.IdentityProviderPort;
import edu.upc.dtak.aran.core.service.ConflictException;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import java.sql.SQLException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.http.HttpStatus;
import org.springframework.http.ProblemDetail;
import org.springframework.web.bind.annotation.ExceptionHandler;
import org.springframework.web.server.ResponseStatusException;
import org.springframework.web.servlet.resource.NoResourceFoundException;

/**
 * Status mapping for {@link ApiExceptionHandler}, exercised directly.
 */
@DisplayName("ApiExceptionHandler status mapping")
class ApiExceptionHandlerTest {

    private final ApiExceptionHandler handler = new ApiExceptionHandler();

    @Test
    @DisplayName("an unmatched route maps to 404, not 500 (F26)")
    void unmatchedRouteIsNotFound() {
        var ex = new NoResourceFoundException(org.springframework.http.HttpMethod.GET, "/actuator/health", "/actuator/health");

        ProblemDetail pd = handler.handleNoResourceFound(ex);

        assertThat(pd.getStatus()).isEqualTo(HttpStatus.NOT_FOUND.value());
        assertThat(pd.getTitle()).isEqualTo("Resource not found");
        assertThat(pd.getDetail()).contains("/actuator/health");
    }

    @Test
    @DisplayName("the handler is bound to NoResourceFoundException, so the catch-all cannot reclaim it")
    void handlerIsBoundToTheSpringException() throws Exception {
        var method = ApiExceptionHandler.class
                .getDeclaredMethod("handleNoResourceFound", NoResourceFoundException.class);
        var annotation = method.getAnnotation(ExceptionHandler.class);

        assertThat(annotation).isNotNull();
        assertThat(annotation.value()).containsExactly(NoResourceFoundException.class);
    }

    @Test
    @DisplayName("J7-F12: each licence refusal names itself with an errorCode a client can branch on")
    void licenceRefusalsCarryAnErrorCode() {
        ProblemDetail required = handler.handleLicenseRequired(
                new edu.upc.dtak.aran.core.licensing.LicenseRequiredException("no license on file"));
        ProblemDetail limit = handler.handleLicenseLimit(
                new edu.upc.dtak.aran.core.licensing.LicenseLimitExceededException("maxUsers", 5, 5));

        assertThat(required.getStatus()).isEqualTo(402);
        assertThat(required.getProperties()).containsEntry("errorCode", "LICENSE_REQUIRED");
        assertThat(limit.getProperties())
                .containsEntry("errorCode", "LICENSE_LIMIT_EXCEEDED")
                .containsEntry("limit", "maxUsers")
                .containsEntry("currentUsage", 5L)
                .containsEntry("maxAllowed", 5L);
    }

    @Test
    @DisplayName("J7-F12: a read-only refusal says whether the licence expired (and when) or was suspended")
    void readOnlyRefusalSaysWhy() {
        java.time.Instant lapsed = java.time.Instant.parse("2026-09-30T00:00:00Z");
        ProblemDetail expired = handler.handleLicenseExpired(new edu.upc.dtak.aran.core.licensing.LicenseExpiredException(
                "the organization's license is ACTIVE (expired at 2026-09-30T00:00:00Z); mutations not allowed",
                edu.upc.dtak.aran.core.domain.LicenseStatus.ACTIVE, lapsed));
        ProblemDetail suspended = handler.handleLicenseExpired(new edu.upc.dtak.aran.core.licensing.LicenseExpiredException(
                "the organization's license is SUSPENDED; mutations not allowed",
                edu.upc.dtak.aran.core.domain.LicenseStatus.SUSPENDED, null));

        assertThat(expired.getStatus()).isEqualTo(402);
        assertThat(expired.getTitle()).isEqualTo("License expired");
        assertThat(expired.getProperties())
                .containsEntry("errorCode", "LICENSE_EXPIRED")
                .containsEntry("licenseStatus", "EXPIRED")
                .containsEntry("expiresAt", "2026-09-30T00:00:00Z");
        assertThat(suspended.getProperties())
                .containsEntry("errorCode", "LICENSE_EXPIRED")
                .containsEntry("licenseStatus", "SUSPENDED")
                .doesNotContainKey("expiresAt");
    }

    @Test
    @DisplayName("a genuinely unhandled exception is still 500, with a generic detail")
    void unhandledIsStill500() {
        ProblemDetail pd = handler.handleThrowable(new RuntimeException("connection reset by peer"));

        assertThat(pd.getStatus()).isEqualTo(500);
        assertThat(pd.getTitle()).isEqualTo("Unexpected error");
        // The exception's own message must never reach the caller — it can carry internals.
        assertThat(pd.getDetail()).isEqualTo("An internal server error occurred.");
    }

    @Test
    @DisplayName("the catch-all defers to a 4xx an ErrorResponse declares, rather than flattening it to 500")
    void deferToDeclaredClientStatus() {
        ProblemDetail pd = handler.handleThrowable(
                new ResponseStatusException(HttpStatus.UNSUPPORTED_MEDIA_TYPE));

        assertThat(pd.getStatus()).isEqualTo(415);
    }

    @Test
    @DisplayName("a 4xx ResponseStatusException keeps the reason its thrower wrote for the caller (S20-6)")
    void clientErrorKeepsItsReason() {
        ProblemDetail pd = handler.handleThrowable(
                new ResponseStatusException(HttpStatus.BAD_REQUEST, "no renames supplied"));

        assertThat(pd.getStatus()).isEqualTo(400);
        assertThat(pd.getTitle()).isEqualTo("Bad Request");
        assertThat(pd.getDetail()).isEqualTo("no renames supplied");
    }

    @Test
    @DisplayName("a declared 5xx keeps its status and stays a server error")
    void deferToDeclaredServerStatus() {
        ProblemDetail pd = handler.handleThrowable(
                new ResponseStatusException(HttpStatus.BAD_GATEWAY));

        assertThat(pd.getStatus()).isEqualTo(502);
    }

    @Test
    @DisplayName("a 5xx's reason stays in the log — it is written for operators, not the caller")
    void serverErrorReasonIsNotExposed() {
        ProblemDetail pd = handler.handleThrowable(new ResponseStatusException(
                HttpStatus.INTERNAL_SERVER_ERROR, "lake at http://aran-lake:8085 refused"));

        assertThat(pd.getStatus()).isEqualTo(500);
        assertThat(pd.getDetail()).isNull();
    }

    @Test
    @DisplayName("a promote refusal is 409 carrying only its code")
    void promoteRefusalCarriesOnlyItsCode() {
        ProblemDetail pd = handler.handleConflict(new PromoteConflictException(
                PromoteConflictException.DRAFT_SUPERSEDED, "superseded"));

        assertThat(pd.getStatus()).isEqualTo(409);
        assertThat(pd.getProperties()).containsOnlyKeys("errorCode")
                .containsEntry("errorCode", PromoteConflictException.DRAFT_SUPERSEDED);
    }

    @Test
    @DisplayName("a compile refused because one is running is 409 with its code and the running job's id")
    void compileAlreadyRunningCarriesTheJobId() {
        java.util.UUID jobId = java.util.UUID.randomUUID();
        ProblemDetail pd = handler.handleConflict(new CompileAlreadyRunningException(jobId));

        assertThat(pd.getStatus()).isEqualTo(409);
        assertThat(pd.getProperties()).containsOnlyKeys("errorCode", "jobId")
                .containsEntry("errorCode", "COMPILE_ALREADY_RUNNING")
                .containsEntry("jobId", jobId.toString());
    }

    @Test
    @DisplayName("any other conflict is 409 with its code alone")
    void otherConflictsCarryOnlyTheirCode() {
        ProblemDetail pd = handler.handleConflict(
                new ConflictException("LIVE_DATASET_RENAME", "'authors' is read live"));

        assertThat(pd.getStatus()).isEqualTo(409);
        assertThat(pd.getTitle()).isEqualTo("Conflict");
        assertThat(pd.getDetail()).isEqualTo("'authors' is read live");
        assertThat(pd.getProperties())
                .containsOnlyKeys("errorCode")
                .containsEntry("errorCode", "LIVE_DATASET_RENAME");
    }

    @Test
    @DisplayName("J6-25: one handler answers every conflict — none is bound to a ConflictException subtype")
    void oneHandlerForEveryConflict() {
        var bound = java.util.Arrays.stream(ApiExceptionHandler.class.getDeclaredMethods())
                .map(m -> m.getAnnotation(ExceptionHandler.class))
                .filter(java.util.Objects::nonNull)
                .flatMap(a -> java.util.Arrays.stream(a.value()))
                .filter(ConflictException.class::isAssignableFrom)
                .toList();

        assertThat(bound).containsExactly(ConflictException.class);
    }

    @Test
    @DisplayName("J6-25: every conflict, a promote refusal included, logs one DEBUG line with its code and sentence")
    void everyConflictLogsOneDebugLine() {
        for (ConflictException ex : java.util.List.of(
                new ConflictException("NO_PENDING_VERSION", "'authors' has no version waiting"),
                new PromoteConflictException(PromoteConflictException.DRAFT_SUPERSEDED,
                        "superseded by a newer compile"))) {
            var events = LogCapture.capture(ApiExceptionHandler.class, Level.DEBUG,
                    () -> handler.handleConflict(ex));

            assertThat(events).as(ex.errorCode()).singleElement().satisfies(event -> {
                assertThat(event.getLevel()).isEqualTo(Level.DEBUG);
                assertThat(event.getFormattedMessage()).contains(ex.errorCode(), ex.getMessage());
            });
        }
    }

    @Test
    @DisplayName("a ConflictException is a 409 carrying its sentence and its errorCode (J2-F12, J4-F11, J2-F21, J6-F6)")
    void conflictIsA409WithItsCode() {
        ProblemDetail pd = handler.handleConflict(new ConflictException(
                ConflictException.NAME_TAKEN, "A data product named 'papers' already exists in this project."));

        assertThat(pd.getStatus()).isEqualTo(409);
        assertThat(pd.getTitle()).isEqualTo("Conflict");
        assertThat(pd.getDetail()).isEqualTo("A data product named 'papers' already exists in this project.");
        assertThat(pd.getProperties()).containsEntry("errorCode", "NAME_TAKEN");
    }

    /** The shape a JPA save's unique violation arrives in: Spring's wrapper over the driver's SQLSTATE. */
    private static DataIntegrityViolationException integrityViolation(String sqlState, String driverMessage) {
        return new DataIntegrityViolationException(
                "could not execute statement; SQL [insert into dataset ...]; constraint [uq_dataset_repository_name]",
                new SQLException(driverMessage, sqlState));
    }

    @Test
    @DisplayName("a unique-key violation is a 409 whose body never quotes the SQL or the constraint")
    void integrityViolationIsA409WithoutInternals() {
        ProblemDetail pd = handler.handleDataIntegrityViolation(integrityViolation("23505",
                "ERROR: duplicate key value violates unique constraint \"uq_dataset_repository_name\""));

        assertThat(pd.getStatus()).isEqualTo(409);
        assertThat(pd.getTitle()).isEqualTo("Conflict");
        assertThat(pd.getDetail())
                .doesNotContain("uq_dataset_repository_name")
                .doesNotContain("insert into")
                .contains("already exists");
        assertThat(pd.getProperties()).containsEntry("errorCode", "CONFLICT");
    }

    @Test
    @DisplayName("Spring's own DuplicateKeyException (JdbcTemplate's translation) is the same 409")
    void duplicateKeyIsA409() {
        ProblemDetail pd = handler.handleDataIntegrityViolation(new DuplicateKeyException("duplicate key"));

        assertThat(pd.getStatus()).isEqualTo(409);
    }

    @Test
    @DisplayName("a NOT NULL, foreign-key or check violation is a server fault — 500, never 'a name already in use'")
    void otherIntegrityViolationsStay500() {
        for (String state : new String[] {"23502", "23503", "23514"}) {
            ProblemDetail pd = handler.handleDataIntegrityViolation(integrityViolation(state, "ERROR: violation"));

            assertThat(pd.getStatus()).as("SQLSTATE %s", state).isEqualTo(500);
            assertThat(pd.getDetail()).isEqualTo("An internal server error occurred.");
            assertThat(pd.getProperties()).as("SQLSTATE %s", state).isNull();
        }
    }

    @Test
    @DisplayName("an integrity violation that says nothing about its cause is not assumed to be a duplicate")
    void causelessViolationIsNotAssumedUnique() {
        assertThat(handler.handleDataIntegrityViolation(
                new DataIntegrityViolationException("constraint [uq_dataset_repository_name]")).getStatus())
                .isEqualTo(500);
    }

    @Test
    @DisplayName("an identity account that already exists is a 409 that says why, not a 500 (J7-F2)")
    void existingAccountIsA409() {
        ProblemDetail pd = handler.handleAccountAlreadyExists(
                new IdentityProviderPort.AccountAlreadyExistsException(
                        "an account with that username or email already exists"));

        assertThat(pd.getStatus()).isEqualTo(409);
        assertThat(pd.getDetail()).contains("already has an account");
        // J7-F7: the likeliest cause of a repeat is a create that timed out in the browser.
        assertThat(pd.getDetail()).contains("If an earlier attempt to add them timed out");
        assertThat(pd.getProperties()).containsEntry("errorCode", "ACCOUNT_EXISTS");
    }

    @Test
    @DisplayName("NoResourceFoundException reaching the catch-all would still be 404, not 500")
    void catchAllAlsoHonoursNoResource() {
        ProblemDetail pd = handler.handleThrowable(
                new NoResourceFoundException(
                        org.springframework.http.HttpMethod.GET, "nope", "/nope"));

        assertThat(pd.getStatus()).isEqualTo(404);
    }

    @Test
    @DisplayName("a neighbour that is down is a 503 naming the component, with no address in the body and one WARN line")
    void unavailableDependencyIs503() {
        var ex = new edu.upc.dtak.aran.core.service.DependencyUnavailableException(
                edu.upc.dtak.aran.core.service.DependencyUnavailableException.Component.GRAPH_STORE,
                "Fuseki request to http://fuseki.internal:3030 failed",
                new java.net.ConnectException("Connection refused"));

        var events = LogCapture.capture(ApiExceptionHandler.class, Level.DEBUG,
                () -> assertThat(handler.handleDependencyUnavailable(ex)).satisfies(pd -> {
                    assertThat(pd.getStatus()).isEqualTo(503);
                    assertThat(pd.getDetail())
                            .startsWith("The graph store is not reachable right now. Try again shortly")
                            .doesNotContain("fuseki.internal").doesNotContain("3030");
                    assertThat(pd.getProperties())
                            .containsOnlyKeys("errorCode", "component")
                            .containsEntry("errorCode", "DEPENDENCY_UNAVAILABLE")
                            .containsEntry("component", "GRAPH_STORE");
                }));

        assertThat(events).singleElement().satisfies(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.WARN);
            assertThat(event.getFormattedMessage()).contains("GRAPH_STORE", "Connection refused");
            assertThat(event.getThrowableProxy()).isNull();
        });
    }

    @Test
    @DisplayName("a database that hands out no connection is the same 503, component DATABASE")
    void lostDatabaseIs503() {
        var refused = new java.sql.SQLTransientConnectionException(
                "HikariPool-1 - Connection is not available, request timed out after 30000ms", "08001");
        for (RuntimeException ex : java.util.List.<RuntimeException>of(
                new org.springframework.transaction.CannotCreateTransactionException(
                        "Could not open JPA EntityManager for transaction", refused),
                new org.springframework.jdbc.CannotGetJdbcConnectionException("Failed to obtain JDBC Connection", refused),
                new org.springframework.dao.DataAccessResourceFailureException("Unable to acquire JDBC Connection", refused))) {
            ProblemDetail pd = handler.handleDatabaseUnavailable(ex);

            assertThat(pd.getStatus()).as(ex.getClass().getSimpleName()).isEqualTo(503);
            assertThat(pd.getDetail()).startsWith("The database is not reachable right now.");
            assertThat(pd.getProperties())
                    .containsEntry("errorCode", "DEPENDENCY_UNAVAILABLE")
                    .containsEntry("component", "DATABASE");
        }
    }
}
