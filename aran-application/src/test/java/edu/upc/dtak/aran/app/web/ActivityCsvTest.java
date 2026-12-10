package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.service.ActivityService.Entry;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The audit export's file format (UI audit J7-F9): RFC 4180 quoting, a stable column order, and a
 * cell that a spreadsheet would run as a formula neutralised — the audit log carries text people
 * typed, and an owner opens the file in Excel.
 */
@DisplayName("ActivityCsv — a file an owner can open without it running anything")
class ActivityCsvTest {

    private static final UUID ID = UUID.fromString("00000000-0000-0000-0000-000000000001");

    private static Entry entry(String targetLabel, String actorName, Map<String, String> detail) {
        return new Entry(ID, Instant.parse("2026-09-30T10:00:00Z"), UUID.fromString("00000000-0000-0000-0000-0000000000a1"),
                actorName, "worksheet.saved", "worksheet", null, targetLabel, null, null, null, "papers", detail);
    }

    @Test
    @DisplayName("a header, then one CRLF-terminated line per event, with the target label in place of its id")
    void shape() {
        String csv = ActivityCsv.render(List.of(entry("Monthly", "Olga Owner", Map.of("version", "2", "tabs", "1"))));

        String[] lines = csv.split("\r\n");
        assertThat(lines[0]).isEqualTo(
                "time_utc,action,actor,actor_id,subject,target_type,target,project,project_id,detail,event_id");
        assertThat(lines[1]).isEqualTo("2026-09-30T10:00:00Z,worksheet.saved,Olga Owner,"
                + "00000000-0000-0000-0000-0000000000a1,,worksheet,Monthly,papers,,tabs=1; version=2,"
                + "00000000-0000-0000-0000-000000000001");
        assertThat(csv).endsWith("\r\n");
    }

    @Test
    @DisplayName("a comma, a quote or a line break in a value quotes the cell and doubles the quotes")
    void quoting() {
        assertThat(ActivityCsv.cell("Smith, J.")).isEqualTo("\"Smith, J.\"");
        assertThat(ActivityCsv.cell("the \"big\" one")).isEqualTo("\"the \"\"big\"\" one\"");
        assertThat(ActivityCsv.cell("two\nlines")).isEqualTo("\"two\nlines\"");
        assertThat(ActivityCsv.cell("plain")).isEqualTo("plain");
        assertThat(ActivityCsv.cell(null)).isEmpty();
        assertThat(ActivityCsv.cell("")).isEmpty();
    }

    @Test
    @DisplayName("a cell a spreadsheet would read as a formula is prefixed so it is shown as text")
    void formulaInjectionIsNeutralised() {
        assertThat(ActivityCsv.cell("=HYPERLINK(\"http://evil\",\"x\")")).isEqualTo("\"'=HYPERLINK(\"\"http://evil\"\",\"\"x\"\")\"");
        assertThat(ActivityCsv.cell("+1+1")).isEqualTo("'+1+1");
        assertThat(ActivityCsv.cell("-2+3")).isEqualTo("'-2+3");
        assertThat(ActivityCsv.cell("@SUM(A1)")).isEqualTo("'@SUM(A1)");
        assertThat(ActivityCsv.cell("\tcmd")).isEqualTo("'\tcmd");
        // Mid-text is not a formula.
        assertThat(ActivityCsv.cell("a=b")).isEqualTo("a=b");
    }

    @Test
    @DisplayName("a typed worksheet title that is a formula reaches the file neutralised")
    void aWorksheetTitleCannotRunInTheSpreadsheet() {
        String csv = ActivityCsv.render(List.of(entry("=cmd|' /C calc'!A0", "Olga Owner", Map.of())));

        assertThat(csv).contains(",'=cmd|' /C calc'!A0,");
        assertThat(csv).doesNotContain(",=cmd");
    }
}
