package edu.upc.dtak.aran.core.operator;

import edu.upc.dtak.aran.core.identity.ProjectAccess;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.jspecify.annotations.NullMarked;

/**
 * The core contract every Aran capability operator implements.
 *
 * <p>Operators are registered automatically via Spring Boot component scanning
 * and dependency injection — eliminating runtime classloaders and complex dynamic registers.
 */
@NullMarked
public interface Operator {

    /**
     * Unique identifier for this operator (e.g., "bootstrapping", "join-discovery").
     */
    String getOperatorId();

    /**
     * Human-readable display name for user interfaces.
     */
    String getDisplayName();

    /**
     * Executes the requested capability operation.
     *
     * @param request the parameters and active tenant boundaries for the execution
     * @return the unified outcome of the operator invocation
     */
    OperatorResult execute(OperatorRequest request);

    /**
     * Executes the operation, reporting stage/percent progress as it goes.
     *
     * <p>The default ignores {@code progress} and delegates to
     * {@link #execute(OperatorRequest)} — an operator with nothing true to say
     * about its own progress needs no change. Operators that run as jobs
     * override this and call {@code progress.stage(...)} at their real phase
     * boundaries.
     *
     * @param progress where to report phases; callers with nowhere to send them
     *                 pass {@link ProgressReporter#NOOP}
     */
    default OperatorResult execute(OperatorRequest request, ProgressReporter progress) {
        return execute(request);
    }

    /**
     * Returns a machine-readable manifest describing this operator's operations
     * and their parameter schemas. The default returns a permissive manifest with
     * no operations listed — override in concrete operators to provide real schemas.
     */
    default OperatorManifest manifest() {
        return new OperatorManifest(getOperatorId(), getDisplayName(), List.of());
    }

    /**
     * Parameters of {@code operation} that only Aran's own services may set — never a caller of
     * the public operator API, which refuses a request carrying one ({@code
     * OperatorInvocationController}). They are left out of {@link #manifest()}: a published
     * parameter is an invitation. The bootstrapping operator's {@code candidateSnapshotId} is the
     * case: a drift check that reads ANY snapshot of the tenant and marks the dataset DRIFTED from
     * it is a service's tool, not a user's (C3 review).
     */
    default Set<String> internalParameters(String operation) {
        return Set.of();
    }

    /**
     * The operations a client may call through the public operator API ({@code
     * OperatorInvocationController}); every other operation is internal to Aran and refused there.
     * Empty by default, so a new operator or operation is closed until someone decides a client
     * needs it: the API is a dispatch surface, and an operation published by accident (a compile
     * that writes the schema draft, a materialize that leaves a file on the server) is authority
     * no route was meant to grant. In-process callers are not bound by this.
     *
     * <p>Each published operation says what it needs of the projects its parameters name: a
     * {@code READ} runs for a viewer, a {@code CHANGE} only for an editor or admin. A map, so an
     * operation cannot be published without saying which; there is no default.
     */
    default Map<String, ProjectAccess.Need> publicOperations() {
        return Map.of();
    }
}
