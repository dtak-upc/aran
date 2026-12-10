package edu.upc.dtak.aran.app.web.dto;

import edu.upc.dtak.aran.core.service.WorkspaceStatusService.AttentionItem;
import edu.upc.dtak.aran.core.service.WorkspaceStatusService.AttentionKind;
import java.util.List;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

/**
 * Data-transfer objects for the dashboard summary API.
 *
 * <p>Every field here is a number the system actually knows or an object it actually holds. The
 * dashboard has no series it cannot source, and shows nothing it cannot count. The audit lines
 * are not here: the home page's recent activity is the Activity page's own read
 * ({@code GET /api/activity}), so one implementation decides who sees which line.
 */
public final class DashboardDtos {

    private DashboardDtos() {
    }

    /**
     * One object waiting on a person (UI audit J1-F11). The page decides where its link goes;
     * the server says what is wrong and with which object.
     *
     * @param subjectId   the dataset or product; null for a draft schema
     * @param subjectName its name; "v3" for a draft
     * @param projectId   the owning project; null for a draft no project's run produced
     * @param repositoryId a dataset's repository
     * @param detail      why, when the object recorded it (a failed product's last error)
     * @param version     a draft's schema version number
     */
    public record AttentionItemDto(
            AttentionKind kind,
            @Nullable UUID subjectId,
            String subjectName,
            @Nullable UUID projectId,
            @Nullable String projectName,
            @Nullable UUID repositoryId,
            @Nullable String detail,
            @Nullable Integer version
    ) {
        public static AttentionItemDto from(AttentionItem item) {
            return new AttentionItemDto(item.kind(), item.subjectId(), item.subjectName(),
                    item.projectId(), item.projectName(), item.repositoryId(), item.detail(),
                    item.version());
        }
    }

    /**
     * One readable project's schema versions. Each project numbers its own versions, so a number
     * means something only beside the project it counts in: the highest number across projects
     * described no schema anyone could open.
     *
     * @param projectId           the project
     * @param activeSchemaVersion its ACTIVE version's number, or {@code null} before its first
     *                            promote
     * @param draftSchemaVersion  its newest version's number when that is a compiled DRAFT newer
     *                            than the active one, else {@code null}
     */
    public record ProjectSchema(
            UUID projectId,
            @Nullable Integer activeSchemaVersion,
            @Nullable Integer draftSchemaVersion
    ) {
    }

    /**
     * The dashboard's whole truth.
     *
     * @param projectSchemas      one entry per project the caller can read, in the order of the
     *                            project list
     * @param enrolledDatasets    datasets enrolled in an integration model of a visible project
     * @param acceptedAlignments  alignments a person accepted in those models
     * @param attention           what is waiting on a person, most urgent first, at most
     *                            {@code WorkspaceStatusService.ATTENTION_LIMIT}
     * @param attentionTotal      how many items there are before that cap
     */
    public record DashboardSummary(
            int projects,
            int repositories,
            int datasets,
            int readyDatasets,
            List<ProjectSchema> projectSchemas,
            int enrolledDatasets,
            int acceptedAlignments,
            List<AttentionItemDto> attention,
            int attentionTotal
    ) {
    }
}
