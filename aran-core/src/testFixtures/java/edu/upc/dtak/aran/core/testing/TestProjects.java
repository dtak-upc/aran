package edu.upc.dtak.aran.core.testing;

import edu.upc.dtak.aran.core.operator.OperatorRequest;
import java.util.HashMap;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * The project a test works in when it is about one project only. Every live schema, version list
 * and engine call belongs to a project, so a single-project test names this one instead of
 * inventing its own, and a test about two projects names this one and another.
 */
public final class TestProjects {

    public static final UUID DEFAULT = UUID.fromString("5e1f0000-0000-4000-8000-00000000f1f1");

    private TestProjects() {
    }

    /** An engine request in {@link #DEFAULT}, unless {@code parameters} already names a project. */
    public static OperatorRequest request(String tenantId, @Nullable UUID userId, String operation,
                                          Map<String, String> parameters) {
        Map<String, String> withProject = new HashMap<>(parameters);
        withProject.putIfAbsent("projectId", DEFAULT.toString());
        return new OperatorRequest(tenantId, userId, operation, withProject);
    }

    public static OperatorRequest request(String tenantId, String operation, Map<String, String> parameters) {
        return request(tenantId, null, operation, parameters);
    }
}
