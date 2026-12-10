package edu.upc.dtak.aran.core.domain.worksheet;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("WorksheetTabs — the tabs document the store keeps (W-B9)")
class WorksheetTabsTest {

    private static WorksheetTab tab(String id, String oql) {
        return new WorksheetTab(id, "Query " + id, "oql", oql, "", null);
    }

    @Test
    @DisplayName("round-trips every field, a run's metadata included, and nothing else")
    void roundTrips() {
        WorksheetRunMeta run = new WorksheetRunMeta(Instant.parse("2026-09-30T10:15:00Z"), "oql", 1000, true,
                412L, 35L, 3, "MIXED");
        List<WorksheetTab> tabs = List.of(
                new WorksheetTab("t1", "Papers", "oql", "SELECT IPaper.title FROM IPaper", "SELECT 1", run),
                new WorksheetTab("t2", "Debug", "sql", "", "SELECT * FROM acm_papers", null));

        String json = WorksheetTabs.toJson(WorksheetTabs.validate(tabs));

        assertThat(WorksheetTabs.fromJson(json)).isEqualTo(tabs);
        assertThat(json).startsWith("{\"format\":1,");
    }

    @Test
    @DisplayName("ignores fields it does not know, so a newer writer's document still opens")
    void toleratesUnknownFields() {
        String json = "{\"format\":1,\"later\":true,\"tabs\":[{\"id\":\"t1\",\"title\":\"A\",\"lang\":\"oql\","
                + "\"oql\":\"SELECT A.* FROM A\",\"sql\":\"\",\"pinned\":true}]}";
        assertThat(WorksheetTabs.fromJson(json)).extracting(WorksheetTab::id).containsExactly("t1");
    }

    @Test
    @DisplayName("an unreadable stored document is a server fault, never the caller's 400")
    void unreadableDocumentIsAServerFault() {
        assertThatThrownBy(() -> WorksheetTabs.fromJson("{\"format\":2,\"tabs\":[]}"))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> WorksheetTabs.fromJson("not json"))
                .isInstanceOf(IllegalStateException.class);
        assertThatThrownBy(() -> WorksheetTabs.fromJson("{\"format\":1,\"tabs\":[{\"id\":\"t\",\"lang\":\"oql\"}]}"))
                .isInstanceOf(IllegalStateException.class);
    }

    @Test
    @DisplayName("at most 50 tabs, as the browser caps them")
    void capsTabs() {
        List<WorksheetTab> fifty = new ArrayList<>();
        for (int i = 0; i < 50; i++) fifty.add(tab("t" + i, ""));
        assertThat(WorksheetTabs.validate(fifty)).hasSize(50);

        List<WorksheetTab> fiftyOne = new ArrayList<>(fifty);
        fiftyOne.add(tab("t50", ""));
        assertThatThrownBy(() -> WorksheetTabs.validate(fiftyOne))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("at most 50 tabs");
    }

    @Test
    @DisplayName("at most 64 KB per buffer: 65,536 bytes of UTF-8, as W-B9 says, not 65,536 characters")
    void capsText() {
        String exactly = "x".repeat(WorksheetTabs.MAX_TEXT);
        assertThat(WorksheetTabs.validate(List.of(tab("t", exactly)))).hasSize(1);
        // One emoji is a surrogate pair: four bytes.
        String over = "x".repeat(WorksheetTabs.MAX_TEXT - 1) + "😀";
        assertThatThrownBy(() -> WorksheetTabs.validate(List.of(tab("t", over))))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("65,539 bytes of OQL")
                .hasMessageContaining("64 KB");
        WorksheetTab sqlOver = new WorksheetTab("s", "S", "sql", "", "y".repeat(WorksheetTabs.MAX_TEXT + 1), null);
        assertThatThrownBy(() -> WorksheetTabs.validate(List.of(sqlOver)))
                .hasMessageContaining("of SQL");
        // Three bytes a character: 21,845 CJK characters fit, 21,846 do not — a third of the old
        // character cap, which stored about 192 KB under a "64 KB" promise.
        assertThat(WorksheetTabs.validate(List.of(tab("t", "語".repeat(21_845))))).hasSize(1);
        assertThatThrownBy(() -> WorksheetTabs.validate(List.of(tab("t", "語".repeat(21_846)))))
                .hasMessageContaining("65,538 bytes");
    }

    @Test
    @DisplayName("utf8Length counts what an encoder writes, a lone surrogate as U+FFFD")
    void utf8Length() {
        assertThat(WorksheetTabs.utf8Length("")).isZero();
        assertThat(WorksheetTabs.utf8Length("abc")).isEqualTo(3);
        assertThat(WorksheetTabs.utf8Length("é")).isEqualTo(2);
        assertThat(WorksheetTabs.utf8Length("語")).isEqualTo(3);
        assertThat(WorksheetTabs.utf8Length("😀")).isEqualTo(4);
        String sample = "SELECT ñ, 語, 😀 FROM x";
        assertThat(WorksheetTabs.utf8Length(sample))
                .isEqualTo(sample.getBytes(java.nio.charset.StandardCharsets.UTF_8).length);
        assertThat(WorksheetTabs.utf8Length("a\uD800b")).as("lone high surrogate").isEqualTo(5);
        assertThat(WorksheetTabs.utf8Length("\uDC00")).as("lone low surrogate").isEqualTo(3);
    }

    @Test
    @DisplayName("refuses an empty worksheet, a repeated tab id, an unknown tier and a negative count")
    void refusesMalformedTabs() {
        assertThatThrownBy(() -> WorksheetTabs.validate(List.of())).hasMessageContaining("at least one tab");
        assertThatThrownBy(() -> WorksheetTabs.validate(List.of(tab("t", ""), tab("t", ""))))
                .hasMessageContaining("share the id");
        assertThatThrownBy(() -> new WorksheetTab("t", "T", "python", "", "", null))
                .hasMessageContaining("oql or sql tier");
        assertThatThrownBy(() -> new WorksheetRunMeta(Instant.now(), "oql", -1, false, null, null, null, null))
                .hasMessageContaining("negative row count");
        assertThatThrownBy(() -> new WorksheetRunMeta(Instant.now(), "oql", 1, false, null, null, null, "LAKE"))
                .hasMessageContaining("read its sources as one of");
    }
}
