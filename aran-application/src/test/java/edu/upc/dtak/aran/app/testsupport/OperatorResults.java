package edu.upc.dtak.aran.app.testsupport;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;

/** Runs OQL through the query-engine operator and reads its {@code run-oql} payload. */
public final class OperatorResults {

    private static final ObjectMapper JSON = new ObjectMapper();

    private OperatorResults() {
    }

    /**
     * {@code run-oql} over {@code projectId}'s live schema, asserted to succeed; the failure names
     * the query and the engine's error.
     */
    public static OperatorResult runOql(Operator queryEngine, TenantContext tenant, UUID userId, UUID projectId,
                                        String oql) {
        OperatorResult result = queryEngine.execute(new OperatorRequest(tenant.value(), userId, "run-oql",
                Map.of("oql", oql, "projectId", projectId.toString())));
        assertThat(result.success())
                .as("run-oql (%s): %s / %s", oql, result.errorCode(), result.errorMessage())
                .isTrue();
        return result;
    }

    public static String planShapeOf(OperatorResult result) throws Exception {
        return JSON.readTree(result.data().get("result")).get("planShapeText").asText();
    }

    public static List<List<String>> rowsOf(OperatorResult result) throws Exception {
        List<List<String>> rows = new ArrayList<>();
        for (JsonNode row : JSON.readTree(result.data().get("result")).get("rows")) {
            List<String> cells = new ArrayList<>();
            for (JsonNode cell : row) {
                cells.add(cell.asText());
            }
            rows.add(cells);
        }
        return rows;
    }
}
