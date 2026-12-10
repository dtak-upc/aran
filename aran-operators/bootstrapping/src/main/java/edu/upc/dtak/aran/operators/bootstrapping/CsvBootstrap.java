package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.source.SnapshotFormats;
import edu.upc.dtak.aran.core.util.DuckDbSession;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.XSD;
import org.jspecify.annotations.NullMarked;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;

/**
 * Bootstraps a CSV file into an RDFS-typed graph with wrapper metadata.
 *
 * <p>The header row produces one {@code rdf:Property} per column, all attached to a
 * single {@code rdfs:Class} for the dataset. Per the paper, all cells start out as
 * {@code xsd:string} — type refinement is profiling's job, not bootstrapping's.
 *
 * <p>Wrapper layer ({@link WrapperVocab}): the root class carries
 * {@code datasetId}, {@code snapshotId}, {@code format="CSV"} and the literal
 * iterator {@code "row"} (CSV iteration is implicit — one record per row). Each
 * property carries its column name as {@code sourceRef}.
 *
 * <p>The columns are the ones the query path's own reader produces: {@code DESCRIBE} over
 * {@link SnapshotFormats#readExpression} for {@code CSV}, the format recorded on the class. The
 * generated wrapper projects each column by its {@code sourceRef}, so a name parsed here any other
 * way — a delimiter guessed from the first line, a header trimmed or de-quoted otherwise than the reader does — is a column the
 * query cannot bind, and every query on the class fails.
 */
@NullMarked
final class CsvBootstrap {

    private static final String FORMAT = "CSV";

    Model bootstrap(String datasetId, String datasetName, String snapshotId, byte[] bytes) throws IOException {
        // The reader answers an empty file with one made-up column, column0, and no rows. A
        // dataset with a column its file never held is worse than a refusal the user can read.
        if (isBlank(bytes)) {
            throw new IOException("The CSV file is empty: it has no header line.");
        }
        Model model = ModelFactory.createDefaultModel();
        Resource cls = SourceGraphs.flatSourceClass(model, datasetId, datasetName, snapshotId,
                FORMAT, "row");

        Path tmp = Files.createTempFile("aran-bootstrap-csv-", SnapshotFormats.fileSuffixFor(FORMAT));
        try {
            Files.write(tmp, bytes);
            String describe = "DESCRIBE SELECT * FROM "
                    + SnapshotFormats.readExpression(FORMAT, tmp.toAbsolutePath().toString());
            try (Connection conn = DuckDbSession.open();
                 Statement stmt = conn.createStatement();
                 ResultSet rs = stmt.executeQuery(describe)) {
                while (rs.next()) {
                    SourceGraphs.sourceProperty(model, cls, datasetId, datasetName,
                            rs.getString("column_name"), XSD.xstring);
                }
            } catch (SQLException e) {
                throw new IOException("DuckDB could not read the CSV file: " + readerReason(e, tmp), e);
            }
        } finally {
            Files.deleteIfExists(tmp);
        }
        return model;
    }

    /**
     * The reader's own reason, which the user can act on, without what surrounds it: the JDBC
     * driver's "unsuccessful or closed pending query result" line, the sniffer's option dump
     * and the statement, both of which carry the server's temporary path.
     */
    static String readerReason(SQLException e, Path file) {
        String message = String.valueOf(e.getMessage()).replace(file.toAbsolutePath().toString(), "the file");
        StringBuilder reason = new StringBuilder();
        for (String line : message.split("\\R")) {
            if (line.contains("pending query result")) continue;
            if (line.isBlank() || line.startsWith("LINE ")) {
                if (reason.length() > 0) break;
                continue;
            }
            if (reason.length() > 0) reason.append(' ');
            reason.append(reason.length() == 0 && line.startsWith("Error: ") ? line.substring(7) : line.strip());
        }
        return reason.length() == 0 ? "no reason given" : reason.toString();
    }

    private static boolean isBlank(byte[] bytes) {
        for (byte b : bytes) {
            if (b != ' ' && b != '\t' && b != '\r' && b != '\n') return false;
        }
        return true;
    }
}
