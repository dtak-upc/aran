package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.domain.DatasetPreview;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Audit J2-F29: a raw preview reads the snapshot as DuckDB does, and says how much of it it shows.
 * The CSV branch split lines on the delimiter, so a quoted title with a comma shifted every later
 * cell under the wrong header; JSON was raw text lines; and nothing said the five rows were five.
 */
@DisplayName("DatasetService raw preview — DuckDB reads every format, the cap is stated (J2-F29)")
class DatasetRawPreviewTest {

    private static byte[] utf8(String s) {
        return s.getBytes(StandardCharsets.UTF_8);
    }

    private static DatasetPreview csv(String content) throws Exception {
        return DatasetPreviewer.previewSnapshot(utf8(content), ".csv",
                "read_csv(%s, header = true, auto_detect = true, all_varchar = true)", DatasetPreviewer.CSV_PREVIEW_ROWS);
    }

    @Test
    @DisplayName("a quoted title with a comma stays in its own cell, under its own header")
    void quotedCommasStayInTheirCell() throws Exception {
        DatasetPreview p = csv("paper_id,title,year\nP-1,\"Joins, revisited\",2021\nP-2,Plain,2022\n");

        assertThat(p.headers()).containsExactly("paper_id", "title", "year");
        assertThat(p.rows().get(0)).containsExactly("P-1", "Joins, revisited", "2021");
    }

    @Test
    @DisplayName("the file's own text is shown — a leading zero is not read away as a number")
    void textIsShownAsWritten() throws Exception {
        DatasetPreview p = csv("code,n\n007,1\n");
        assertThat(p.rows().get(0).get(0)).isEqualTo("007");
    }

    @Test
    @DisplayName("past the cap the preview says it is truncated; at or under it, it does not")
    void truncationIsMeasured() throws Exception {
        StringBuilder six = new StringBuilder("a\n");
        for (int i = 0; i < 6; i++) six.append(i).append('\n');
        DatasetPreview over = csv(six.toString());
        assertThat(over.rows()).hasSize(5);
        assertThat(over.rowLimit()).isEqualTo(5);
        assertThat(over.truncated()).isTrue();

        DatasetPreview exact = csv("a\n1\n2\n3\n4\n5\n");
        assertThat(exact.rows()).hasSize(5);
        assertThat(exact.truncated()).isFalse();
    }

    @Test
    @DisplayName("a JSON array of records is shown as a table of its fields, not as lines of text")
    void jsonIsTabulated() throws Exception {
        DatasetPreview p = DatasetPreviewer.previewSnapshot(
                utf8("[{\"id\": 1, \"name\": \"Ada\"},\n {\"id\": 2, \"name\": \"Grace\"}]"),
                ".json", "read_json_auto(%s)", DatasetPreviewer.JSON_PREVIEW_ROWS);

        assertThat(p.headers()).containsExactly("id", "name");
        assertThat(p.rows()).extracting(r -> r.get(1)).containsExactly("Ada", "Grace");
        assertThat(p.truncated()).isFalse();
    }

    /** previewRawDataset over one stored snapshot, as the service reads it from the lake. */
    private static DatasetPreview rawPreview(String content, String contentType) {
        return rawPreview(content, contentType, null);
    }

    /** As above, with the controller's answer to "when was this snapshot taken" (null: none given). */
    private static DatasetPreview rawPreview(String content, String contentType,
                                             java.util.function.Function<String, java.util.Optional<java.time.Instant>> takenAt) {
        return rawPreview(utf8(content), contentType, takenAt);
    }

    /**
     * Through the service, then checks the scratch directory the download was streamed into is
     * gone: it holds a whole snapshot, and a dropped cleanup would leave it on disk until restart.
     */
    private static DatasetPreview rawPreview(byte[] content, String contentType,
                                             java.util.function.Function<String, java.util.Optional<java.time.Instant>> takenAt) {
        java.util.concurrent.atomic.AtomicReference<java.nio.file.Path> target =
                new java.util.concurrent.atomic.AtomicReference<>();
        try {
            return rawPreview(content, contentType, takenAt, target, false);
        } finally {
            assertThat(target.get()).as("the preview streamed the snapshot to a file").isNotNull();
            assertThat(target.get().getParent()).doesNotExist();
        }
    }

    private static DatasetPreview rawPreview(byte[] content, String contentType,
                                             java.util.function.Function<String, java.util.Optional<java.time.Instant>> takenAt,
                                             java.util.concurrent.atomic.AtomicReference<java.nio.file.Path> target,
                                             boolean failMidDownload) {
        java.util.UUID tenant = java.util.UUID.randomUUID();
        java.util.UUID project = java.util.UUID.randomUUID();
        java.util.UUID repository = java.util.UUID.randomUUID();
        java.util.UUID dataset = java.util.UUID.randomUUID();
        edu.upc.dtak.aran.core.identity.AuthenticatedUser caller = new edu.upc.dtak.aran.core.identity.AuthenticatedUser(
                java.util.UUID.randomUUID(), "sub", tenant, edu.upc.dtak.aran.core.domain.TenantRole.MEMBER);
        edu.upc.dtak.aran.core.domain.DatasetRepository datasets =
                org.mockito.Mockito.mock(edu.upc.dtak.aran.core.domain.DatasetRepository.class);
        DataRepositoryService repositories = org.mockito.Mockito.mock(DataRepositoryService.class);
        edu.upc.dtak.aran.core.domain.LakeClient lake =
                org.mockito.Mockito.mock(edu.upc.dtak.aran.core.domain.LakeClient.class);
        org.mockito.Mockito.when(repositories.getRepository(caller, project, repository,
                edu.upc.dtak.aran.core.identity.ProjectAccess.Need.READ)).thenReturn(
                new edu.upc.dtak.aran.core.domain.FileSystemRepository(repository, project, tenant, "files", ""));
        org.mockito.Mockito.when(datasets.findById(org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.eq(dataset))).thenReturn(java.util.Optional.of(
                new edu.upc.dtak.aran.core.domain.Dataset(dataset, repository, "acm", "", "snap-1")));
        // Served only by streaming to a file: the byte-array download throws, so a preview that
        // held the whole snapshot in the heap fails every test that reads through here.
        org.mockito.Mockito.when(lake.downloadSnapshot(org.mockito.ArgumentMatchers.any(),
                org.mockito.ArgumentMatchers.anyString())).thenThrow(
                new AssertionError("a preview must not hold the snapshot as an array"));
        org.mockito.Mockito.when(lake.downloadSnapshotTo(org.mockito.ArgumentMatchers.eq(tenant),
                org.mockito.ArgumentMatchers.eq("snap-1"),
                org.mockito.ArgumentMatchers.any(java.nio.file.Path.class))).thenAnswer(call -> {
                    target.set(call.<java.nio.file.Path>getArgument(2));
                    java.nio.file.Files.write(target.get(), content);
                    if (failMidDownload) throw new IllegalStateException("lake connection reset");
                    return contentType;
                });
        DatasetService service = DatasetServiceFixture.over(datasets, repositories, lake).build();

        return takenAt == null
                ? service.previewRawDataset(caller, project, repository, dataset, snapshotId -> java.util.Optional.empty())
                : service.previewRawDataset(caller, project, repository, dataset, takenAt);
    }

    @Test
    @DisplayName("the preview says when the copy it shows was taken, asked for the very snapshot it read (J2-F29)")
    void itSaysWhenTheCopyWasTaken() {
        java.time.Instant taken = java.time.Instant.parse("2026-07-01T09:00:00Z");
        List<String> askedFor = new java.util.ArrayList<>();
        DatasetPreview p = rawPreview("a\n1\n", "text/csv", snapshotId -> {
            askedFor.add(snapshotId);
            return java.util.Optional.of(taken);
        });

        assertThat(p.snapshotTakenAt()).isEqualTo(taken);
        assertThat(askedFor).containsExactly("snap-1");
        assertThat(rawPreview("a\n1\n", "text/csv").snapshotTakenAt()).isNull();
    }

    @Test
    @DisplayName("a lookup of that time that fails leaves it out; it never fails a preview that worked")
    void aFailedTimeLookupLeavesItOut() {
        DatasetPreview p = rawPreview("a\n1\n", "text/csv", snapshotId -> {
            throw new IllegalStateException("db down");
        });
        assertThat(p.rows()).hasSize(1);
        assertThat(p.snapshotTakenAt()).isNull();
    }

    @Test
    @DisplayName("previewRawDataset itself: a downloaded CSV snapshot keeps its quoted comma, and says it shows the first 5")
    void throughTheService() {
        StringBuilder content = new StringBuilder("paper_id,title,year\n");
        for (int i = 1; i <= 7; i++) content.append("P-").append(i).append(",\"Joins, part ").append(i).append("\",2021\n");

        DatasetPreview p = rawPreview(content.toString(), "text/csv");

        assertThat(p.unit()).isEqualTo(DatasetPreview.Unit.ROWS);
        assertThat(p.headers()).containsExactly("paper_id", "title", "year");
        assertThat(p.rows().get(0)).containsExactly("P-1", "Joins, part 1", "2021");
        assertThat(p.rows()).hasSize(5);
        assertThat(p.rowLimit()).isEqualTo(5);
        assertThat(p.truncated()).isTrue();
    }

    @Test
    @DisplayName("a JSON document that cannot be tabulated is shown as its first lines, and says they are lines (C3 review)")
    void untabulableJsonIsLines() {
        StringBuilder content = new StringBuilder("{\n");
        for (int i = 1; i <= 30; i++) content.append("  \"k").append(i).append("\": [").append(i).append(",\n");

        DatasetPreview p = rawPreview(content.toString(), "application/json");

        assertThat(p.unit()).isEqualTo(DatasetPreview.Unit.LINES);
        assertThat(p.headers()).containsExactly("Raw JSON");
        assertThat(p.rows()).hasSize(DatasetPreviewer.JSON_PREVIEW_ROWS);
        assertThat(p.truncated()).isTrue();
    }

    @Test
    @DisplayName("a download that fails half way fails the preview and leaves no scratch directory behind")
    void aFailedDownloadLeavesNoScratch() {
        java.util.concurrent.atomic.AtomicReference<java.nio.file.Path> target =
                new java.util.concurrent.atomic.AtomicReference<>();

        org.assertj.core.api.Assertions.assertThatThrownBy(() ->
                        rawPreview(utf8("a\n1\n"), "text/csv", null, target, true))
                .isInstanceOf(PreviewFailedException.class)
                .hasMessageContaining("lake connection reset");
        assertThat(target.get()).isNotNull();
        assertThat(target.get().getParent()).doesNotExist();
    }

    @Test
    @DisplayName("previewRawDataset reads a parquet snapshot, told by its first bytes, from the file it streamed")
    void parquetThroughTheService() throws Exception {
        java.nio.file.Path parquet = edu.upc.dtak.aran.core.testing.ParquetFiles.write(
                "raw-preview-fixture-", "SELECT * FROM range(25) t(n)");
        try {
            DatasetPreview p = rawPreview(java.nio.file.Files.readAllBytes(parquet),
                    "application/octet-stream", null);

            assertThat(p.headers()).containsExactly("n");
            assertThat(p.rows()).hasSize(DatasetPreviewer.PARQUET_PREVIEW_ROWS);
            assertThat(p.rows().get(0)).containsExactly("0");
            assertThat(p.truncated()).isTrue();
        } finally {
            java.nio.file.Files.deleteIfExists(parquet);
        }
    }

    @Test
    @DisplayName("the plain constructor states no cap — other previews keep their meaning")
    void noCapByDefault() {
        DatasetPreview p = new DatasetPreview(List.of("a"), List.of());
        assertThat(p.rowLimit()).isNull();
        assertThat(p.truncated()).isFalse();
        assertThat(p.unit()).isEqualTo(DatasetPreview.Unit.ROWS);
    }
}
