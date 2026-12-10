package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.core.service.ActivityService.Entry;
import java.util.List;
import java.util.Map;
import java.util.TreeMap;
import java.util.stream.Collectors;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * The audit log as a CSV file (UI audit J7-F9): RFC 4180 quoting, and one defence the format
 * itself does not have.
 *
 * <p>A spreadsheet reads a cell that starts with {@code =}, {@code +}, {@code -} or {@code @} as a
 * formula, and an audit line carries text a person typed — a worksheet's or token's name, a
 * project's. Opened by an owner, {@code =HYPERLINK(...)} in a worksheet title would run. Such a
 * cell is prefixed with an apostrophe, which the spreadsheet shows as text and drops.
 */
@NullMarked
final class ActivityCsv {

    private static final String HEADER = "time_utc,action,actor,actor_id,subject,target_type,target,project,"
            + "project_id,detail,event_id";

    private ActivityCsv() {
    }

    static String render(List<Entry> entries) {
        StringBuilder out = new StringBuilder(HEADER).append("\r\n");
        for (Entry e : entries) {
            out.append(String.join(",",
                    cell(e.occurredAt().toString()),
                    cell(e.action()),
                    cell(e.actorName()),
                    cell(e.actorId() == null ? null : e.actorId().toString()),
                    cell(e.subjectName()),
                    cell(e.targetType()),
                    cell(e.targetLabel() != null ? e.targetLabel() : e.targetId() == null ? null : e.targetId().toString()),
                    cell(e.projectName()),
                    cell(e.projectId() == null ? null : e.projectId().toString()),
                    cell(detail(e.detail())),
                    cell(e.id().toString())))
                    .append("\r\n");
        }
        return out.toString();
    }

    /** {@code key=value; key=value}, in key order, so two exports of one line are byte-equal. */
    private static String detail(Map<String, String> metadata) {
        return new TreeMap<>(metadata).entrySet().stream()
                .map(kv -> kv.getKey() + "=" + kv.getValue())
                .collect(Collectors.joining("; "));
    }

    static String cell(@Nullable String value) {
        if (value == null || value.isEmpty()) {
            return "";
        }
        String text = value;
        char first = text.charAt(0);
        if (first == '=' || first == '+' || first == '-' || first == '@' || first == '\t' || first == '\r') {
            text = "'" + text;
        }
        boolean quote = text.indexOf(',') >= 0 || text.indexOf('"') >= 0 || text.indexOf('\n') >= 0
                || text.indexOf('\r') >= 0;
        return quote ? "\"" + text.replace("\"", "\"\"") + "\"" : text;
    }
}
