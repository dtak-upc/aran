package edu.upc.dtak.aran.core.domain.worksheet;

import java.util.LinkedHashMap;
import java.util.Map;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * A worksheet's name and its tabs' names by id — what a product's "From worksheet X, tab Y" shows
 * (W-B10), with the tabs document parsed once. A products listing names many products from one
 * worksheet; parsing up to fifty 64 K tabs per product to read two titles was the cost avoided.
 */
@NullMarked
public record WorksheetTitles(UUID id, String title, Map<String, String> tabTitles) {

    public WorksheetTitles {
        tabTitles = Map.copyOf(tabTitles);
    }

    public static WorksheetTitles of(Worksheet w) {
        Map<String, String> tabs = new LinkedHashMap<>();
        for (WorksheetTab t : w.tabs()) {
            tabs.putIfAbsent(t.id(), t.title());
        }
        return new WorksheetTitles(w.id(), w.title(), tabs);
    }
}
