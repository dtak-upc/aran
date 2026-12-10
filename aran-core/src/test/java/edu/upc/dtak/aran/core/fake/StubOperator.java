package edu.upc.dtak.aran.core.fake;

import edu.upc.dtak.aran.core.domain.AuditedActor;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import org.apache.jena.rdf.model.Model;

/** An {@link Operator} whose {@code execute} is the test's own lambda. */
public final class StubOperator implements Operator {

    private final String operatorId;
    private final Function<OperatorRequest, OperatorResult> body;

    private StubOperator(String operatorId, Function<OperatorRequest, OperatorResult> body) {
        this.operatorId = operatorId;
        this.body = body;
    }

    public static StubOperator of(String operatorId, Function<OperatorRequest, OperatorResult> body) {
        return new StubOperator(operatorId, body);
    }

    /**
     * A query-engine stub for which every rule checks and runs clean over a promoted class: the
     * two operations enforcing a rule asks for.
     */
    public static StubOperator queryEngineAcceptingConstraints() {
        return of("query-engine", request -> switch (request.operation()) {
            case "validate-constraint" -> OperatorResult.success(Map.of("status", "ok", "validated", "true"));
            case "constraint-impact" -> OperatorResult.success(Map.of("status", "ok"));
            default -> OperatorResult.failure("UNEXPECTED", request.operation());
        });
    }

    /**
     * What a schema-integration stub answers once it has written {@code graph} as the draft — an
     * {@code incremental-integrate} request through {@code replaceDraftFromBase} on its
     * {@code baseVersionId}, anything else through {@code replaceDraft} — with no mapping applied
     * or deferred.
     */
    public static OperatorResult draftWritten(GraphStore store, TenantContext tenant,
                                              OperatorRequest req, Model graph) {
        AuditedActor actor = new AuditedActor(req.userId());
        UUID projectId = UUID.fromString(req.parameters().get("projectId"));
        GraphVersion draft = "incremental-integrate".equals(req.operation())
                ? store.replaceDraftFromBase(tenant, projectId,
                        UUID.fromString(req.parameters().get("baseVersionId")), graph, actor)
                : store.replaceDraft(tenant, projectId, graph, actor);
        return OperatorResult.success(Map.of(
                "draftVersionId", draft.id().toString(),
                "appliedMappingIds", "",
                "deferredMappingIds", ""));
    }

    @Override
    public String getOperatorId() {
        return operatorId;
    }

    @Override
    public String getDisplayName() {
        return "stub";
    }

    @Override
    public OperatorResult execute(OperatorRequest request) {
        return body.apply(request);
    }
}
