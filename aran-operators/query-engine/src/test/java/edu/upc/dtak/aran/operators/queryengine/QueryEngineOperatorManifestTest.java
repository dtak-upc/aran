package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.operator.OperationSpec;
import edu.upc.dtak.aran.core.operator.OperatorManifest;
import edu.upc.dtak.aran.core.operator.ParameterSpec;
import org.junit.jupiter.api.Test;

import java.util.List;
import java.util.Optional;

import static org.assertj.core.api.Assertions.assertThat;

class QueryEngineOperatorManifestTest {

    private QueryEngineOperator newOperator() {
        return QueryEngineFixtures.operator().build();
    }

    @Test
    void manifestListsAllFourteenOperations() {
        OperatorManifest manifest = newOperator().manifest();

        assertThat(manifest.operatorId()).isEqualTo("query-engine");
        assertThat(manifest.operations().stream().map(OperationSpec::name))
                .containsExactlyInAnyOrder(
                        "catalog", "cube-evidence", "explain", "run", "rewrite-oql", "check-oql", "oql-references", "run-oql",
                        "validate-constraint", "constraint-impact", "verify-wrapper", "materialize-oql", "preview-parquet",
                        "materialize-product-sql", "materialize-source-sql", "dataset-reach");
    }

    @Test
    void everyOperationRequiresAProject() {
        assertThat(newOperator().manifest().operations()).allSatisfy(op ->
                assertThat(op.parameters()).filteredOn(p -> p.name().equals("projectId"))
                        .singleElement().satisfies(p -> assertThat(p.required()).isTrue()));
    }

    @Test
    void runOqlRequiresItsProjectAndOneOqlParameter() {
        OperationSpec runOql = findOperation(newOperator().manifest(), "run-oql");

        // Required parameters only: a total count went red when paging added an optional
        // `offset`, though the property this is named for still held.
        List<ParameterSpec> required = runOql.parameters().stream()
                .filter(ParameterSpec::required).toList();
        assertThat(required).extracting(ParameterSpec::name).containsExactly("projectId", "oql");

        // `limit` is a data product read's own page size (J6-F11, V37 gap 3).
        assertThat(runOql.parameters().stream().filter(p -> !p.required()).map(ParameterSpec::name))
                .containsExactly("offset", "limit");
    }

    @Test
    void previewParquetRequiresItsProjectAndASnapshot() {
        OperationSpec previewParquet = findOperation(newOperator().manifest(), "preview-parquet");

        assertThat(previewParquet.parameters()).hasSize(3);

        List<ParameterSpec> required = previewParquet.parameters().stream()
                .filter(ParameterSpec::required).toList();
        assertThat(required).extracting(ParameterSpec::name).containsExactly("projectId", "snapshotId");

        List<ParameterSpec> optional = previewParquet.parameters().stream()
                .filter(p -> !p.required()).toList();
        assertThat(optional).hasSize(1);
        assertThat(optional.get(0).name()).isEqualTo("limit");
    }

    private static OperationSpec findOperation(OperatorManifest manifest, String name) {
        Optional<OperationSpec> found = manifest.operations().stream()
                .filter(op -> op.name().equals(name))
                .findFirst();
        assertThat(found).as("operation '%s' present in manifest", name).isPresent();
        return found.get();
    }
}
