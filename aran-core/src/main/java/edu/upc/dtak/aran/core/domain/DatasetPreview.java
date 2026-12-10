package edu.upc.dtak.aran.core.domain;

import java.time.Instant;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * Represents a lightweight grid/tabular preview of a dataset.
 *
 * @param rowLimit  how many rows the preview was capped at, when it was — so a screen can say
 *                  "first 5 rows" instead of letting a sample pass for the whole (audit J2-F29);
 *                  null for a preview that states no cap
 * @param truncated whether the source has more rows than the preview shows — measured by reading
 *                  one row past the cap, never guessed
 * @param unit      what one entry of {@code rows} is — a record, or a line of the file's own text
 *                  (a JSON document no reader could tabulate), so "first 20 rows" is never said
 *                  over 20 lines of pretty-printed text (C3 review)
 * @param snapshotTakenAt when the copy shown was taken into Aran — its first bootstrap's schema
 *                  capture — so a sample of last quarter's upload does not pass for today's data
 *                  (J2-F29's "the snapshot taken &lt;date&gt;"); null when no capture names it
 *                  (a preview of something other than a stored snapshot, or one read before any)
 */
@NullMarked
public record DatasetPreview(
        List<String> headers,
        List<List<Object>> rows,
        @Nullable Integer rowLimit,
        boolean truncated,
        Unit unit,
        @Nullable Instant snapshotTakenAt
) {
    /** What one entry of a preview's {@code rows} is. */
    public enum Unit {
        /** A record of the source, one cell per header. */
        ROWS,
        /** A line of the file's text, shown as it is because it could not be read as a table. */
        LINES
    }

    public DatasetPreview {
        if (headers == null) {
            throw new IllegalArgumentException("headers must not be null");
        }
        if (rows == null) {
            throw new IllegalArgumentException("rows must not be null");
        }
        if (unit == null) {
            throw new IllegalArgumentException("unit must not be null");
        }
    }

    /** A preview that does not say when its copy was taken. */
    public DatasetPreview(List<String> headers, List<List<Object>> rows, @Nullable Integer rowLimit, boolean truncated,
                          Unit unit) {
        this(headers, rows, rowLimit, truncated, unit, null);
    }

    /** A preview of records. */
    public DatasetPreview(List<String> headers, List<List<Object>> rows, @Nullable Integer rowLimit, boolean truncated) {
        this(headers, rows, rowLimit, truncated, Unit.ROWS);
    }

    /** This preview, saying when the copy it shows was taken. */
    public DatasetPreview withSnapshotTakenAt(@Nullable Instant takenAt) {
        return new DatasetPreview(headers, rows, rowLimit, truncated, unit, takenAt);
    }

    /** A preview that states no cap. */
    public DatasetPreview(List<String> headers, List<List<Object>> rows) {
        this(headers, rows, null, false);
    }
}
