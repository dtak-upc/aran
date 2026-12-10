package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.domain.ParquetExtract;
import edu.upc.dtak.aran.core.util.Names;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import org.jspecify.annotations.NullMarked;

/**
 * The tail the DuckDB-backed extractors share once their read is wired on the connection: COPY the
 * read into a staged parquet file, refuse it over the import ceiling, count its rows and hand back
 * its bytes. Each caller keeps its own temp file, extensions, secrets and outer error messages —
 * the parts that differ, and the parts that hold a credential.
 */
@NullMarked
final class ParquetCopy {

    private ParquetCopy() {}

    /**
     * Copy {@code SELECT * FROM readExpr} into {@code target} and read it back.
     *
     * <p>{@code readExpr} must name a location only, with every credential bound on the connection
     * beforehand: a failed COPY's message is echoed into the thrown exception, because a wrong key,
     * region or location is exactly what it explains. {@code copySubject} and
     * {@code ceilingSubject} name the source in the two messages this raises
     * ("failed to copy {@code <copySubject>}: …", "{@code <ceilingSubject>} produced N bytes …").
     */
    static ParquetExtract copy(Statement stmt, String readExpr, Path target, long maxBytes,
                       String copySubject, String ceilingSubject) throws SQLException, IOException {
        String targetLiteral = Names.sqlLiteral(target.toAbsolutePath().toString());

        // COPY TO overwrites, but the temp file already exists (createTempFile made it) and
        // DuckDB's COPY refuses to clobber unless told; delete it first so COPY writes fresh.
        Files.deleteIfExists(target);
        try {
            stmt.execute("COPY (SELECT * FROM " + readExpr + ") TO '" + targetLiteral
                    + "' (FORMAT PARQUET)");
        } catch (SQLException e) {
            throw new IllegalStateException(
                    "failed to copy " + copySubject + ": " + e.getMessage(), e);
        }

        long sizeBytes = Files.size(target);
        if (sizeBytes > maxBytes) {
            throw new IllegalStateException(ceilingSubject + " produced " + sizeBytes
                    + " bytes of parquet, over the " + maxBytes + "-byte import ceiling");
        }

        long rowCount = countRows(stmt, targetLiteral);
        return new ParquetExtract(Files.readAllBytes(target), rowCount);
    }

    /**
     * The row count of the parquet file at {@code targetLiteral} (already a SQL-literal body).
     * DuckDB answers {@code count(*)} from the row-group metadata without scanning the file.
     */
    static long countRows(Statement stmt, String targetLiteral) throws SQLException {
        try (ResultSet rs = stmt.executeQuery(
                "SELECT count(*) FROM read_parquet('" + targetLiteral + "')")) {
            return rs.next() ? rs.getLong(1) : 0L;
        }
    }
}
