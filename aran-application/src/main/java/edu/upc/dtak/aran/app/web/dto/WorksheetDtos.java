package edu.upc.dtak.aran.app.web.dto;

import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetRunMeta;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetSummary;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetTab;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * The saved-worksheet API's wire shapes (W-B9). Typed on the wire, one opaque document at rest:
 * {@code WorksheetTabs} is the only thing that turns one into the other.
 *
 * <p>Text and run metadata only — no field here can carry a result row (§4.3 S9).
 */
public final class WorksheetDtos {

    private WorksheetDtos() {
    }

    /**
     * What a tab remembers about its last run.
     *
     * @param lang   {@code oql} or {@code sql}
     * @param access {@code MATERIALIZED} | {@code FEDERATED} | {@code MIXED} | {@code UNKNOWN}, or null
     */
    public record RunMetaDto(Instant ranAt, String lang, long rowCount, boolean hasMore,
                             @Nullable Long plannedMs, @Nullable Long ranMs,
                             @Nullable Integer schemaVersion, @Nullable String access) {

        static @Nullable RunMetaDto from(@Nullable WorksheetRunMeta m) {
            return m == null ? null : new RunMetaDto(m.ranAt(), m.lang(), m.rowCount(), m.hasMore(),
                    m.plannedMs(), m.ranMs(), m.schemaVersion(), m.access());
        }

        WorksheetRunMeta toDomain() {
            return new WorksheetRunMeta(ranAt, lang, rowCount, hasMore, plannedMs, ranMs, schemaVersion, access);
        }
    }

    /**
     * One tab: its id (the client's, and what a product's lineage names), its title, the tier it is
     * on, and both buffers — each at most 64 KB (65,536 bytes of UTF-8).
     */
    public record TabDto(String id, String title, String lang, String oql, String sql,
                         @Nullable RunMetaDto lastRun) {

        static TabDto from(WorksheetTab t) {
            return new TabDto(t.id(), t.title(), t.lang(), t.oql(), t.sql(), RunMetaDto.from(t.lastRun()));
        }

        /** @throws IllegalArgumentException (a 400) for a malformed tab */
        WorksheetTab toDomain() {
            return new WorksheetTab(id, title, lang, oql == null ? "" : oql, sql == null ? "" : sql,
                    lastRun == null ? null : lastRun.toDomain());
        }
    }

    /**
     * Body of {@code POST /api/projects/{projectId}/worksheets} and of {@code PUT …/{id}}: the title
     * and at most 50 tabs. A {@code PUT} also needs {@code If-Match} with the version it edited.
     */
    public record SaveWorksheetRequest(@NotBlank String title, @NotNull List<@NotNull TabDto> tabs) {

        /** @throws IllegalArgumentException (a 400) for a missing or malformed tab list */
        public List<WorksheetTab> domainTabs() {
            if (tabs == null) {
                throw new IllegalArgumentException("A worksheet holds at least one tab.");
            }
            return tabs.stream().map(TabDto::toDomain).toList();
        }
    }

    /**
     * A worksheet as a listing shows it — no tabs.
     *
     * @param ownerName     the owner's display name; null when the account is gone
     * @param ownedByCaller whether the caller may save over it or delete it — otherwise it opens
     *                      read-only and offers "Duplicate to edit"
     * @param version       what {@code If-Match} must name to save over it
     */
    public record WorksheetSummaryDto(UUID id, UUID projectId, String title, UUID ownerId,
                                      @Nullable String ownerName, boolean ownedByCaller, long version,
                                      Instant createdAt, Instant updatedAt) {

        public static WorksheetSummaryDto from(WorksheetSummary s, @Nullable String ownerName, UUID caller) {
            return new WorksheetSummaryDto(s.id(), s.projectId(), s.title(), s.ownerId(), ownerName,
                    s.ownerId().equals(caller), s.version(), s.createdAt(), s.updatedAt());
        }
    }

    /** A worksheet with its tabs. The {@code ETag} response header carries {@code version} too. */
    public record WorksheetDto(UUID id, UUID projectId, String title, UUID ownerId,
                               @Nullable String ownerName, boolean ownedByCaller, long version,
                               Instant createdAt, Instant updatedAt, List<TabDto> tabs) {

        public static WorksheetDto from(Worksheet w, @Nullable String ownerName, UUID caller) {
            return new WorksheetDto(w.id(), w.projectId(), w.title(), w.ownerId(), ownerName,
                    w.ownedBy(caller), w.version(), w.createdAt(), w.updatedAt(),
                    w.tabs().stream().map(TabDto::from).toList());
        }
    }
}
