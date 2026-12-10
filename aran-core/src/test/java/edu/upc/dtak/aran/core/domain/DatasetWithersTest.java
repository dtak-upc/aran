package edu.upc.dtak.aran.core.domain;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The copies a background job saves over the row it read. Each changes what it names and nothing
 * else — a copy that dropped graphJson or the status wiped them from the stored row on every
 * profiling run once — and each drops the label, because {@code save} writes it only on insert.
 */
@DisplayName("Dataset — the with… copies keep every other component and carry no label")
class DatasetWithersTest {

    private static final ColumnProfile PROFILE = new ColumnProfile(
            UUID.randomUUID(), UUID.randomUUID(), "title", 0, "VARCHAR",
            3, null, 1.0, 0.0, 1.0, 1, 1, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0,
            5, 3, 4.0, 3, 1, 1, 1.0, 0.0, "a", "c", false, false, List.of(), List.of());

    private static final Dataset ROW = new Dataset(UUID.randomUUID(), UUID.randomUUID(), "acm", "papers",
            "snap-1", List.of(PROFILE), "{\"graph\":1}", DatasetStatus.READY, "ACM papers");

    @Test
    @DisplayName("withSnapshotId changes the snapshot only")
    void withSnapshotId() {
        assertThat(ROW.withSnapshotId("snap-2")).isEqualTo(copy("acm", "papers", "snap-2", List.of(PROFILE),
                "{\"graph\":1}", DatasetStatus.READY));
    }

    @Test
    @DisplayName("withBootstrapStatus changes the status only")
    void withBootstrapStatus() {
        assertThat(ROW.withBootstrapStatus(DatasetStatus.DRIFTED)).isEqualTo(copy("acm", "papers", "snap-1",
                List.of(PROFILE), "{\"graph\":1}", DatasetStatus.DRIFTED));
    }

    @Test
    @DisplayName("withDescription changes the description only")
    void withDescription() {
        assertThat(ROW.withDescription("theses")).isEqualTo(copy("acm", "theses", "snap-1", List.of(PROFILE),
                "{\"graph\":1}", DatasetStatus.READY));
    }

    @Test
    @DisplayName("withGraph changes the source graph and the status only")
    void withGraph() {
        assertThat(ROW.withGraph("{\"graph\":2}", DatasetStatus.PENDING)).isEqualTo(copy("acm", "papers",
                "snap-1", List.of(PROFILE), "{\"graph\":2}", DatasetStatus.PENDING));
    }

    @Test
    @DisplayName("no copy carries the label: one would put back a label a person changed meanwhile")
    void noCopyCarriesTheLabel() {
        assertThat(List.of(
                ROW.withSnapshotId("snap-2"),
                ROW.withBootstrapStatus(DatasetStatus.DRIFTED),
                ROW.withDescription("theses"),
                ROW.withGraph(null, null)))
                .allSatisfy(copy -> assertThat(copy.displayLabel()).isNull());
    }

    private static Dataset copy(String name, String description, String snapshotId, List<ColumnProfile> columns,
                                String graphJson, DatasetStatus status) {
        return new Dataset(ROW.id(), ROW.repositoryId(), name, description, snapshotId, columns, graphJson, status);
    }
}
