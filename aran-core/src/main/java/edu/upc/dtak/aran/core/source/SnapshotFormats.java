package edu.upc.dtak.aran.core.source;

import edu.upc.dtak.aran.core.util.Names;
import java.nio.file.Path;
import java.util.Locale;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Which DuckDB reader function reads a snapshot of a given format.
 *
 * <p>One place, because there were three and they had already drifted:
 * {@code SnapshotCache.transcodeToParquet} sent {@code TSV} to {@code read_csv_auto} while both
 * resolvers in {@code QueryEngineOperator} sent it to {@code read_json_auto}. A TSV snapshot was
 * therefore parsed one way when the cache filled and another way when it did not — the same
 * dataset, two schemas, decided by whether a cache entry happened to exist.
 *
 * <p>Every reader chosen from a format name comes from here; the bug above is what a second copy
 * of that choice costs. Adding a format also touches two neighbours that answer a different
 * question (S7-3): {@code ConstraintDiscoveryOperator.readExpressionFor}, keyed on the content
 * type the lake recorded, and {@code DatasetPreviewer.previewReadExpression}, keyed on the
 * downloaded bytes' magic number and content type.
 *
 * <p>It lives in aran-core because the query engine and the bootstrapping operator both read it
 * and neither may depend on the other. A DuckDB-specific module, should one be split out, is its
 * natural home.
 */
@NullMarked
public final class SnapshotFormats {

    private SnapshotFormats() {
    }

    /**
     * The DuckDB table function for {@code format}.
     *
     * <p>JSON is the fallback rather than an error on purpose: the lake records a snapshot's format
     * from the upload's content type, which is absent often enough that failing here would break
     * datasets that read perfectly well. {@code read_json_auto} is the most forgiving reader, so an
     * unrecognised format degrades to a parse attempt rather than to a hard failure.
     */
    public static String readerFor(@Nullable String format) {
        return switch (format == null ? "" : format.toUpperCase(Locale.ROOT)) {
            case "CSV", "TSV" -> "read_csv_auto";
            case "PARQUET" -> "read_parquet";
            default -> "read_json_auto";
        };
    }

    /**
     * The temp-file extension to download a snapshot of this format into.
     *
     * <p>Lives beside {@link #readerFor} because the two are one decision seen twice: a file
     * written with a {@code .json} suffix and then read with {@code read_csv_auto} is a bug, and
     * keeping them apart is how that bug gets written.
     */
    public static String fileSuffixFor(@Nullable String format) {
        return switch (format == null ? "" : format.toUpperCase(Locale.ROOT)) {
            case "CSV" -> ".csv";
            case "TSV" -> ".tsv";
            case "PARQUET" -> ".parquet";
            default -> ".json";
        };
    }

    /**
     * A complete read expression over {@code location}, with the single quotes DuckDB needs.
     *
     * <p>The options are the reader contract bootstrap records against. {@code header=true}
     * states that the file has a header, where the sniffer would guess "no header" for a file
     * whose header cells look like its data (years over counts) and name the columns
     * {@code column0}, {@code column1}. The sniffer still takes the header from the first line
     * that fits the file's columns, skipping lines before it that do not. {@code sample_size=-1}
     * decides a CSV column's type, and a JSON document's keys, over the whole file: with DuckDB's
     * default sample of 20 480 rows, a text cell further down failed every query on the class
     * with a conversion error, and a key first seen further down was not a column at all.
     * {@code map_inference_threshold=-1} keeps one column per JSON key: over the whole file, keys
     * present in few records (or more than 200 of them) made the reader fold each record into one
     * {@code MAP} column, and every wrapper naming a key failed to bind.
     *
     * @param location a filesystem path or a URI; escaped by {@link Names#sqlLiteral}
     */
    public static String readExpression(@Nullable String format, String location) {
        String reader = readerFor(format);
        String options = switch (reader) {
            case "read_csv_auto" -> ", header=true, sample_size=-1";
            case "read_json_auto" -> ", sample_size=-1, map_inference_threshold=-1";
            default -> "";
        };
        return reader + "('" + Names.sqlLiteral(location) + "'" + options + ")";
    }

    /** {@link #readExpression} over a local parquet file, by its absolute path. */
    public static String readParquet(Path file) {
        return readExpression("PARQUET", file.toAbsolutePath().toString());
    }
}
