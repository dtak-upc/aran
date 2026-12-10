package edu.upc.dtak.aran.adapter.persistence;

import edu.upc.dtak.aran.core.domain.ProfileRun.ColumnNote;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import org.jspecify.annotations.NullMarked;
import tools.jackson.core.JacksonException;
import tools.jackson.databind.ObjectMapper;
import tools.jackson.databind.json.JsonMapper;

/**
 * The two JSON arrays of a {@code column_profile_run} row (V51): {@code [{"column":…,"reason":…}]}.
 * Written only by {@link JpaDatasetRepository#saveProfileRun}, read only by its finder, so the
 * shape lives in one file.
 */
@NullMarked
final class ProfileRunJson {

    private static final ObjectMapper JSON = JsonMapper.builder().build();

    private ProfileRunJson() {
    }

    static String write(List<ColumnNote> notes) {
        List<Map<String, String>> rows = new ArrayList<>();
        for (ColumnNote n : notes) {
            rows.add(Map.of("column", n.column(), "reason", n.reason()));
        }
        try {
            return JSON.writeValueAsString(rows);
        } catch (JacksonException e) {
            throw new IllegalStateException("could not encode profile-run notes", e);
        }
    }

    /** A document this class did not write reads as no notes rather than failing a profile read. */
    @SuppressWarnings("unchecked")
    static List<ColumnNote> read(String json) {
        try {
            List<Map<String, Object>> rows = JSON.readValue(json, List.class);
            List<ColumnNote> out = new ArrayList<>();
            for (Map<String, Object> row : rows) {
                out.add(new ColumnNote(String.valueOf(row.get("column")), String.valueOf(row.get("reason"))));
            }
            return out;
        } catch (RuntimeException e) { // JacksonException is one; so is a row that is not an object
            return List.of();
        }
    }
}
