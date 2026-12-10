package edu.upc.dtak.aran.core.testing;

import edu.upc.dtak.aran.core.util.Names;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;

/**
 * Parquet files for a test: a query's result written to one, and one read back.
 *
 * <p>Each call opens its own in-memory DuckDB and closes it before returning, so no connection
 * outlives the read that needed it.
 */
public final class ParquetFiles {

    private ParquetFiles() {}

    /** Writes {@code select}'s result to a new temp file whose name starts with {@code prefix}. */
    public static Path write(String prefix, String select) throws IOException, SQLException {
        Path target = Files.createTempFile(prefix, ".parquet");
        writeTo(target, select);
        return target;
    }

    /** Writes {@code select}'s result to {@code target}, replacing any file already there. */
    public static void writeTo(Path target, String select) throws IOException, SQLException {
        Files.deleteIfExists(target);
        try (Connection c = DriverManager.getConnection("jdbc:duckdb:");
             Statement s = c.createStatement()) {
            s.execute("COPY (" + select + ") TO " + location(target) + " (FORMAT PARQUET)");
        }
    }

    public static long rowCount(Path parquet) throws SQLException {
        try (Connection c = DriverManager.getConnection("jdbc:duckdb:");
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT count(*) FROM read_parquet(" + location(parquet) + ")")) {
            rs.next();
            return rs.getLong(1);
        }
    }

    /**
     * Every row, its cells in column order with each SQL NULL kept in place — so a row that
     * carries a null stays distinguishable from one that lacks a column, and a column swap shows.
     */
    public static List<List<Object>> rows(Path parquet) throws SQLException {
        return rows(parquet, false);
    }

    /** Every row's non-null cells in column order: a row reads as what it actually carries. */
    public static List<List<Object>> rowsWithoutNulls(Path parquet) throws SQLException {
        return rows(parquet, true);
    }

    public static List<String> columnNames(Path parquet) throws SQLException {
        List<String> names = new ArrayList<>();
        try (Connection c = DriverManager.getConnection("jdbc:duckdb:");
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("DESCRIBE SELECT * FROM read_parquet(" + location(parquet) + ")")) {
            while (rs.next()) {
                names.add(rs.getString("column_name"));
            }
        }
        return names;
    }

    /** The first row's {@code column} as text, an SQL NULL read as the empty string. */
    public static String firstRowText(Path parquet, String column) throws SQLException {
        try (Connection c = DriverManager.getConnection("jdbc:duckdb:");
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT " + Names.sqlIdentifier(column)
                     + " FROM read_parquet(" + location(parquet) + ")")) {
            rs.next();
            String value = rs.getString(1);
            return value == null ? "" : value;
        }
    }

    private static List<List<Object>> rows(Path parquet, boolean dropNulls) throws SQLException {
        List<List<Object>> rows = new ArrayList<>();
        try (Connection c = DriverManager.getConnection("jdbc:duckdb:");
             Statement s = c.createStatement();
             ResultSet rs = s.executeQuery("SELECT * FROM read_parquet(" + location(parquet) + ")")) {
            int columns = rs.getMetaData().getColumnCount();
            while (rs.next()) {
                List<Object> row = new ArrayList<>();   // permits null cells, unlike List.of
                for (int i = 1; i <= columns; i++) {
                    Object value = rs.getObject(i);
                    if (value != null || !dropNulls) {
                        row.add(value);
                    }
                }
                rows.add(row);
            }
        }
        return rows;
    }

    private static String location(Path file) {
        return "'" + Names.sqlLiteral(file.toAbsolutePath().toString()) + "'";
    }
}
