package edu.upc.dtak.aran.core.fake;

import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import java.util.Map;

/**
 * A bootstrapping operator that succeeds and does nothing.
 *
 * <p>Every import ends in a bootstrap, and the tests run the job body inline, so an orchestrator
 * with no operators would fail them with OPERATOR_NOT_FOUND — a failure about the fixture, not
 * about the import under test.
 */
public final class NoopBootstrapOperator implements Operator {

    @Override
    public String getOperatorId() {
        return "bootstrapping";
    }

    @Override
    public String getDisplayName() {
        return "no-op bootstrap";
    }

    @Override
    public OperatorResult execute(OperatorRequest request) {
        return OperatorResult.success(Map.of());
    }
}
