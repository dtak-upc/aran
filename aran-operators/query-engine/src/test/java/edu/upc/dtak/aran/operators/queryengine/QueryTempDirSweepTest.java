package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.lang.management.ManagementFactory;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.time.Instant;
import java.time.temporal.ChronoUnit;

import static org.assertj.core.api.Assertions.assertThat;

/** The startup sweep of what a killed process left in the temporary directory. */
class QueryTempDirSweepTest {

    private static final Instant CUTOFF = Instant.now().minus(1, ChronoUnit.HOURS);
    private static final FileTime BEFORE = FileTime.from(CUTOFF.minus(1, ChronoUnit.DAYS));

    private static Path old(Path p) throws Exception {
        Files.setLastModifiedTime(p, BEFORE);
        return p;
    }

    @Test
    @DisplayName("a killed run's workspaces, results, spill directories and extracts are removed and counted")
    void leftoversAreRemoved(@TempDir Path tmp) throws Exception {
        Path work = Files.createDirectories(tmp.resolve("aran-query-work"));
        Path workspace = Files.createDirectories(work.resolve("q-1"));
        old(Files.write(workspace.resolve("snapshot.parquet"), new byte[100]));
        old(workspace);
        Path result = old(Files.write(work.resolve("aran-product-1.parquet"), new byte[20]));
        Path spill = Files.createDirectories(tmp.resolve(DuckDbSession.SPILL_PREFIX + "x"));
        old(Files.write(spill.resolve("duckdb_temp_storage-0.tmp"), new byte[7]));
        old(spill);
        Path extract = old(Files.write(tmp.resolve("aran-extract-1.parquet"), new byte[3]));

        QueryTempDir.Swept swept = QueryTempDir.sweep(tmp, CUTOFF);

        assertThat(swept).isEqualTo(new QueryTempDir.Swept(4, 130));
        assertThat(workspace).doesNotExist();
        assertThat(result).doesNotExist();
        assertThat(spill).doesNotExist();
        assertThat(extract).doesNotExist();
        assertThat(work).as("the working directory itself stays").isDirectory();
    }

    @Test
    @DisplayName("a killed run's tap settings, bootstrap, preview and discovery files are removed; the caches stay")
    void scratchFilesOfOtherWorkAreRemoved(@TempDir Path tmp) throws Exception {
        Path tapSettings = old(Files.write(tmp.resolve("aran-tap-1.json"), new byte[11]));
        Path tapRecords = old(Files.write(tmp.resolve("aran-singer-1.ndjson"), new byte[2]));
        Path bootstrapCsv = old(Files.write(tmp.resolve("aran-bootstrap-csv-1.csv"), new byte[3]));
        Path bootstrapParquet = old(Files.write(tmp.resolve("aran-bootstrap-parquet-1.parquet"), new byte[4]));
        Path bootstrapSnapshot = old(Files.write(tmp.resolve("aran-bootstrap-snapshot-1.data"), new byte[10]));
        Path discovery = old(Files.write(tmp.resolve("aran-lima-ds-1.csv"), new byte[5]));
        Path wrapperPreview = Files.createDirectories(tmp.resolve("aran-wrapper-preview-1"));
        old(Files.write(wrapperPreview.resolve("snapshot.parquet"), new byte[6]));
        old(wrapperPreview);
        Path rawPreview = Files.createDirectories(tmp.resolve("aran-raw-preview-1"));
        old(Files.write(rawPreview.resolve("snapshot.csv"), new byte[7]));
        old(rawPreview);
        // The caches' default homes are beside them and start with the same five letters.
        Path snapshotCache = Files.createDirectories(tmp.resolve("aran-snapshot-cache"));
        old(Files.write(snapshotCache.resolve("entry.parquet"), new byte[8]));
        old(snapshotCache);
        Path wrapperCache = Files.createDirectories(tmp.resolve("aran-wrapper-cache"));
        old(Files.write(wrapperCache.resolve("entry.parquet"), new byte[9]));
        old(wrapperCache);

        QueryTempDir.Swept swept = QueryTempDir.sweep(tmp, CUTOFF);

        assertThat(swept).isEqualTo(new QueryTempDir.Swept(8, 48));
        assertThat(tapSettings).doesNotExist();
        assertThat(tapRecords).doesNotExist();
        assertThat(bootstrapCsv).doesNotExist();
        assertThat(bootstrapParquet).doesNotExist();
        assertThat(bootstrapSnapshot).doesNotExist();
        assertThat(discovery).doesNotExist();
        assertThat(wrapperPreview).doesNotExist();
        assertThat(rawPreview).doesNotExist();
        assertThat(snapshotCache.resolve("entry.parquet")).exists();
        assertThat(wrapperCache.resolve("entry.parquet")).exists();
    }

    @Test
    @DisplayName("an entry still being written, and anything that is not Aran's, stay")
    void liveAndForeignEntriesStay(@TempDir Path tmp) throws Exception {
        Path work = Files.createDirectories(tmp.resolve("aran-query-work"));
        // An old directory with one fresh file is a query still running.
        Path live = Files.createDirectories(work.resolve("q-live"));
        Files.write(live.resolve("result.parquet"), new byte[5]);
        old(live);
        Path freshSpill = Files.createDirectories(tmp.resolve(DuckDbSession.SPILL_PREFIX + "y"));
        Path foreign = old(Files.write(tmp.resolve("someone-else.tmp"), new byte[5]));

        QueryTempDir.Swept swept = QueryTempDir.sweep(tmp, CUTOFF);

        assertThat(swept).isEqualTo(new QueryTempDir.Swept(0, 0));
        assertThat(live.resolve("result.parquet")).exists();
        assertThat(freshSpill).exists();
        assertThat(foreign).exists();
    }

    @Test
    @DisplayName("at startup, what a crashed run wrote a minute before this one started is removed; what this run wrote stays")
    void aRestartRightAfterACrashSweeps(@TempDir Path tmp) throws Exception {
        // A container restarted at once after a crash: its last query wrote moments before the
        // new JVM started, and must still count as left over.
        FileTime justBefore = FileTime.from(Instant.ofEpochMilli(
                ManagementFactory.getRuntimeMXBean().getStartTime()).minus(1, ChronoUnit.MINUTES));
        Path work = Files.createDirectories(tmp.resolve("aran-query-work"));
        Path crashed = Files.createDirectories(work.resolve("q-crashed"));
        Files.setLastModifiedTime(Files.write(crashed.resolve("result.parquet"), new byte[9]), justBefore);
        Files.setLastModifiedTime(crashed, justBefore);
        Path ours = Files.createDirectories(work.resolve("q-ours"));
        Files.write(ours.resolve("result.parquet"), new byte[5]);

        QueryTempDir.Swept swept = QueryTempDir.sweep(tmp, QueryTempDir.startupCutoff());

        assertThat(swept).isEqualTo(new QueryTempDir.Swept(1, 9));
        assertThat(crashed).doesNotExist();
        assertThat(ours.resolve("result.parquet")).exists();
    }

    @Test
    @DisplayName("a temporary directory with no working directory in it is not an error")
    void nothingToSweep(@TempDir Path tmp) {
        assertThat(QueryTempDir.sweep(tmp, CUTOFF)).isEqualTo(new QueryTempDir.Swept(0, 0));
    }
}
