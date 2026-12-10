package edu.upc.dtak.aran.core.domain.worksheet;

import com.fasterxml.jackson.core.JsonProcessingException;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import java.time.Instant;
import java.time.format.DateTimeParseException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * A worksheet's tabs as the one JSON document {@code worksheet.tabs_json} stores (V48) — this
 * class is its only author and its only reader. The adapter stores the string and never looks
 * inside it (the {@code cube_definition} precedent, V41), so a new tab field is a change here and
 * no migration.
 *
 * <p>The document is versioned by a field ({@code "format": 1}, audit §4.6: "keep it minimal and
 * versioned by a field") so a later shape can be read beside this one. Unknown fields are ignored
 * on the way in, which is what lets a newer writer's document still open in an older reader.
 *
 * <p>The caps are the store's, and the browser applies the same numbers before it ever sends
 * (`worksheetTabs.ts` MAX_TABS / MAX_TEXT, `utf8Length`): at most {@value #MAX_TABS} tabs, and at
 * most 64 KB — {@value #MAX_TEXT} bytes of UTF-8 — in each buffer, as W-B9 states it. Counted in
 * bytes, not characters: a cap in UTF-16 units let a CJK tab store three times what "64 KB" says.
 * Both sides count with the same rule, {@link #utf8Length}, a lone surrogate as the three bytes
 * of the U+FFFD an encoder writes for it, so they agree on every text.
 */
@NullMarked
public final class WorksheetTabs {

    public static final int FORMAT = 1;
    public static final int MAX_TABS = 50;
    public static final int MAX_TEXT = 64 * 1024;

    private static final ObjectMapper JSON = new ObjectMapper();

    private WorksheetTabs() {
    }

    /**
     * The tabs a save may store, or why not: one to {@value #MAX_TABS} of them, ids unique, each
     * buffer within {@value #MAX_TEXT} bytes of UTF-8.
     *
     * @throws IllegalArgumentException with a sentence for the person saving
     */
    public static List<WorksheetTab> validate(@Nullable List<WorksheetTab> tabs) {
        if (tabs == null || tabs.isEmpty()) {
            throw new IllegalArgumentException("A worksheet holds at least one tab.");
        }
        if (tabs.size() > MAX_TABS) {
            throw new IllegalArgumentException("A worksheet holds at most " + MAX_TABS
                    + " tabs; this one has " + tabs.size() + ". Close some before saving.");
        }
        Set<String> ids = new HashSet<>();
        for (WorksheetTab tab : tabs) {
            if (!ids.add(tab.id())) {
                throw new IllegalArgumentException("Two tabs share the id '" + tab.id() + "'.");
            }
            requireWithinCap(tab, "OQL", tab.oql());
            requireWithinCap(tab, "SQL", tab.sql());
        }
        return List.copyOf(tabs);
    }

    private static void requireWithinCap(WorksheetTab tab, String tier, String text) {
        // A text of MAX_TEXT units or fewer that needs no counting: every unit is at most 3 bytes.
        if (text.length() * 3L <= MAX_TEXT) {
            return;
        }
        int bytes = utf8Length(text);
        if (bytes > MAX_TEXT) {
            throw new IllegalArgumentException(String.format(Locale.ROOT,
                    "Tab '%s' holds %,d bytes of %s; a saved tab keeps at most 64 KB (%,d bytes of UTF-8). "
                            + "It still runs — trim it, or keep it out of the saved worksheet.",
                    tab.title(), bytes, tier, MAX_TEXT));
        }
    }

    /**
     * The length of {@code text} in UTF-8 bytes, without encoding it: one byte below U+0080, two
     * below U+0800, four for a surrogate pair, three otherwise — a lone surrogate included, as the
     * U+FFFD an encoder writes in its place. {@code worksheetTabs.ts}'s {@code utf8Length} is the
     * same rule, so the browser refuses exactly what this refuses.
     */
    public static int utf8Length(CharSequence text) {
        int bytes = 0;
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c < 0x80) {
                bytes += 1;
            } else if (c < 0x800) {
                bytes += 2;
            } else if (Character.isHighSurrogate(c) && i + 1 < text.length()
                    && Character.isLowSurrogate(text.charAt(i + 1))) {
                bytes += 4;
                i++;
            } else {
                bytes += 3;
            }
        }
        return bytes;
    }

    /** The stored document for {@code tabs}, which must already have passed {@link #validate}. */
    public static String toJson(List<WorksheetTab> tabs) {
        ObjectNode root = JSON.createObjectNode();
        root.put("format", FORMAT);
        ArrayNode array = root.putArray("tabs");
        for (WorksheetTab tab : tabs) {
            ObjectNode t = array.addObject();
            t.put("id", tab.id());
            t.put("title", tab.title());
            t.put("lang", tab.lang());
            t.put("oql", tab.oql());
            t.put("sql", tab.sql());
            WorksheetRunMeta run = tab.lastRun();
            if (run != null) {
                ObjectNode r = t.putObject("lastRun");
                r.put("ranAt", run.ranAt().toString());
                r.put("lang", run.lang());
                r.put("rowCount", run.rowCount());
                r.put("hasMore", run.hasMore());
                if (run.plannedMs() != null) r.put("plannedMs", run.plannedMs());
                if (run.ranMs() != null) r.put("ranMs", run.ranMs());
                if (run.schemaVersion() != null) r.put("schemaVersion", run.schemaVersion());
                if (run.access() != null) r.put("access", run.access());
            }
        }
        try {
            return JSON.writeValueAsString(root);
        } catch (JsonProcessingException e) {
            // A tree of strings and numbers cannot fail to serialise; if it does it is a bug.
            throw new IllegalStateException("could not write a worksheet's tabs", e);
        }
    }

    /**
     * The tabs a stored document holds.
     *
     * @throws IllegalStateException when the document is unreadable — a bug or a hand-edited row,
     *         never the caller's input, so it must not surface as a 400
     */
    public static List<WorksheetTab> fromJson(String json) {
        try {
            JsonNode root = JSON.readTree(json);
            if (root == null || root.path("format").asInt(-1) != FORMAT || !root.path("tabs").isArray()) {
                throw new IllegalStateException("not a format-" + FORMAT + " worksheet document");
            }
            List<WorksheetTab> tabs = new ArrayList<>();
            for (JsonNode t : root.path("tabs")) {
                tabs.add(new WorksheetTab(text(t, "id"), text(t, "title"), text(t, "lang"),
                        t.path("oql").asText(""), t.path("sql").asText(""), runOf(t.get("lastRun"))));
            }
            return List.copyOf(tabs);
        } catch (JsonProcessingException | IllegalArgumentException | DateTimeParseException e) {
            throw new IllegalStateException("a stored worksheet's tabs are unreadable", e);
        }
    }

    private static @Nullable WorksheetRunMeta runOf(@Nullable JsonNode r) {
        if (r == null || !r.isObject()) {
            return null;
        }
        return new WorksheetRunMeta(Instant.parse(text(r, "ranAt")), text(r, "lang"),
                r.path("rowCount").asLong(), r.path("hasMore").asBoolean(),
                r.hasNonNull("plannedMs") ? r.get("plannedMs").asLong() : null,
                r.hasNonNull("ranMs") ? r.get("ranMs").asLong() : null,
                r.hasNonNull("schemaVersion") ? r.get("schemaVersion").asInt() : null,
                r.hasNonNull("access") ? r.get("access").asText() : null);
    }

    private static String text(JsonNode node, String field) {
        JsonNode value = node.get(field);
        if (value == null || !value.isTextual()) {
            throw new IllegalArgumentException("missing '" + field + "'");
        }
        return value.asText();
    }
}
