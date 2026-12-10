package edu.upc.dtak.aran.app.web.dto;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRegistration;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.domain.ProfileRun;
import edu.upc.dtak.aran.core.service.DatasetReachService;
import edu.upc.dtak.aran.core.service.DatasetReachService.DatasetReach;
import java.time.Instant;
import edu.upc.dtak.aran.core.source.DatasetAccessMode;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.Size;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.UUID;
import org.jspecify.annotations.Nullable;

public final class DatasetDtos {

    private DatasetDtos() {
    }

    /**
     * A dataset as a client registers or edits it.
     *
     * @param name         the identifier: class and property IRIs and a live dataset's table are
     *                     named from it, so an edit must send the stored one back unchanged
     *                     (UI-OD8 — a different one is refused with 409)
     * @param displayLabel what people call it (V50); blank or absent means none, and on an edit
     *                     (PUT, a full replacement) that clears a label the dataset had
     */
    public record DatasetRequest(
            @NotBlank(message = "dataset name is required")
            @Size(max = 255, message = "dataset name must be at most 255 characters")
            String name,

            @Size(max = 4000, message = "description must be at most 4000 characters")
            String description,

            @Size(max = Dataset.MAX_DISPLAY_LABEL,
                    message = "display label must be at most " + Dataset.MAX_DISPLAY_LABEL + " characters")
            @Nullable String displayLabel
    ) {
        public Dataset toDomain(UUID id, UUID repositoryId) {
            return new Dataset(
                id,
                repositoryId,
                name.trim(),
                description == null ? "" : description.trim(),
                null,
                List.of(),
                null,
                null,
                displayLabel
            );
        }
    }

    /** Body of the import-from-table request: which scanned table to snapshot. */
    public record ImportTableRequest(
            @NotBlank(message = "tableName is required")
            @Size(max = 255, message = "tableName must be at most 255 characters")
            String tableName
    ) {}

    /** Body of the import-from-stream request (T6): which of a tap's streams to pull. */
    public record ImportStreamRequest(
            @NotBlank(message = "stream is required")
            @Size(max = 255, message = "stream must be at most 255 characters")
            String stream
    ) {}

    /** Body of the import-from-Iceberg request (Gap 2): which {@code namespace.table} to copy. */
    public record ImportIcebergTableRequest(
            @NotBlank(message = "tableIdentifier is required")
            // The identifier becomes the dataset's name, so it is bounded like one.
            @Size(max = 255, message = "tableIdentifier must be at most 255 characters")
            String tableIdentifier
    ) {}

    /**
     * @param name           the identifier (immutable since UI-OD8): what IRIs and a live table
     *                       are named from, and what keys the dataset in URLs and tests
     * @param accessMode     how queries read this dataset — from its snapshot, live, or live with a
     *                       lake copy (J2-F3). Computed per response from the repository, never
     *                       stored: it follows the repository's federation setting and the
     *                       dataset's own copy, both of which can change.
     * @param displayLabel   what people call it (V50); null shows {@code name}
     * @param pendingVersion a new version held for review (V50, J2-F23); null when none waits
     * @param refresh        its upstream refresh policy and freshness (J2-F17); null when it has
     *                       no upstream — an upload, or a dataset read live. Only the list routes
     *                       fill it; a single-dataset answer leaves it null and the per-repository
     *                       {@code refresh-policies} route stays the authority
     * @param reach          whether queries read it yet, and which copy; like {@code refresh},
     *                       only the list routes fill it
     */
    public record DatasetResponse(
            UUID id,
            UUID repositoryId,
            String name,
            String description,
            String snapshotId,
            DatasetStatus bootstrapStatus,
            DatasetAccessMode accessMode,
            @Nullable String displayLabel,
            @Nullable PendingVersionSummary pendingVersion,
            edu.upc.dtak.aran.app.web.DatasetRefreshController.@Nullable RefreshResponse refresh,
            @Nullable ReachDto reach
    ) {
        public static DatasetResponse from(Dataset d, DatasetAccessMode accessMode) {
            return from(d, accessMode, null, null, null);
        }

        public static DatasetResponse from(Dataset d, DatasetAccessMode accessMode,
                                           @Nullable PendingDatasetVersion pending,
                                           edu.upc.dtak.aran.app.web.DatasetRefreshController.@Nullable RefreshResponse refresh,
                                           @Nullable DatasetReach reach) {
            return new DatasetResponse(
                d.id(),
                d.repositoryId(),
                d.name(),
                d.description(),
                d.snapshotId(),
                d.bootstrapStatus(),
                accessMode,
                d.displayLabel(),
                pending == null ? null : PendingVersionSummary.from(pending),
                refresh,
                reach == null ? null : ReachDto.from(reach)
            );
        }
    }

    /**
     * Whether queries read a dataset yet ({@code DatasetReachService}).
     *
     * @param versionNumber      the ACTIVE version that reads it, in the LIVE states
     * @param draftVersionNumber the draft that holds it ({@code IN_DRAFT}), or, for an earlier
     *                           copy, the draft that already pins the newest one
     * @param classes            the integrated classes it feeds in the ACTIVE version
     */
    public record ReachDto(DatasetReachService.State state, @Nullable Integer versionNumber,
                           @Nullable Integer draftVersionNumber, List<String> classes) {
        static ReachDto from(DatasetReach reach) {
            return new ReachDto(reach.state(), reach.versionNumber(), reach.draftVersionNumber(), reach.classes());
        }
    }

    /**
     * A new version held for review (V50, J2-F23): which file, uploaded when and by whom. The
     * snapshot id stays server-side — a client applies or discards the held version by dataset.
     */
    public record PendingVersionSummary(@Nullable String filename, Instant uploadedAt, @Nullable UUID uploadedBy) {
        public static PendingVersionSummary from(PendingDatasetVersion version) {
            return new PendingVersionSummary(version.filename(), version.uploadedAt(), version.uploadedBy());
        }
    }

    /**
     * The stored column profiles of one dataset (J3-F1), one group per thing profiled.
     *
     * <p>A dataset can carry several generations at once (V36): freyja over the raw snapshot
     * ({@code SNAPSHOT}), over one source class's wrapper output ({@code WRAPPER_OUTPUT}) or live
     * binding ({@code FEDERATED_LIVE}), and the relational catalog's own statistics ({@code
     * HARVESTED}). They measure different things under the same column names, so they are never
     * merged: the tab shows which one it is reading, and whether the planner may take it as key
     * evidence ({@link ColumnProfile#admissibleAsKeyEvidence()} — the planner's own rule).
     */
    public record DatasetProfilesResponse(UUID datasetId, List<ProfileGroup> groups) {

        /** Snapshot first — what join discovery reads — then the per-class generations, then estimates. */
        private static final List<String> SUBJECT_ORDER = List.of(
                ColumnProfile.SUBJECT_SNAPSHOT, ColumnProfile.SUBJECT_WRAPPER_OUTPUT,
                ColumnProfile.SUBJECT_FEDERATED_LIVE, ColumnProfile.SUBJECT_HARVESTED);

        public static DatasetProfilesResponse from(UUID datasetId, List<ColumnProfile> profiles) {
            return from(datasetId, profiles, List.of());
        }

        /**
         * As above, with what each generation's run observed (J3-F10). A run whose generation stored
         * no columns — an empty snapshot, or every column excluded or failed — is still a group, so
         * the tab reads "profiled just now: 0 rows" rather than "not profiled".
         */
        public static DatasetProfilesResponse from(UUID datasetId, List<ColumnProfile> profiles,
                                                   List<ProfileRun> runs) {
            Map<List<@Nullable String>, List<ColumnProfile>> bySubject = new LinkedHashMap<>();
            for (ColumnProfile p : profiles) {
                bySubject.computeIfAbsent(Arrays.asList(p.subject(), p.classIri()),
                        k -> new ArrayList<>()).add(p);
            }
            Map<List<@Nullable String>, ProfileRun> runByGeneration = new LinkedHashMap<>();
            for (ProfileRun r : runs) {
                runByGeneration.put(Arrays.asList(r.subject(), r.classIri()), r);
                bySubject.computeIfAbsent(Arrays.asList(r.subject(), r.classIri()), k -> new ArrayList<>());
            }
            List<ProfileGroup> groups = new ArrayList<>();
            bySubject.forEach((key, rows) -> {
                String subject = Objects.requireNonNull(key.get(0));
                ProfileRun run = runByGeneration.get(key);
                groups.add(new ProfileGroup(
                        subject,
                        key.get(1),
                        ColumnProfile.admissibleAsKeyEvidence(subject),
                        run == null ? null : ProfileRunSummary.from(run),
                        rows.stream()
                                .sorted(Comparator.comparingInt(ColumnProfile::columnIndex)
                                        .thenComparing(ColumnProfile::columnName))
                                .map(StoredColumnProfile::from)
                                .toList()));
            });
            groups.sort(Comparator
                    .comparingInt((ProfileGroup g) -> subjectRank(g.subject()))
                    .thenComparing(ProfileGroup::subject)
                    .thenComparing(g -> Objects.requireNonNullElse(g.classIri(), "")));
            return new DatasetProfilesResponse(datasetId, List.copyOf(groups));
        }

        private static int subjectRank(String subject) {
            int i = SUBJECT_ORDER.indexOf(subject);
            return i < 0 ? SUBJECT_ORDER.size() : i;
        }
    }

    /**
     * @param keyEvidence whether the planner may read these rows as proof that a column is unique
     *                    — false for {@code HARVESTED} (a catalog estimate) and {@code
     *                    FEDERATED_LIVE} (exact when taken, decaying after)
     */
    public record ProfileGroup(
            String subject,
            @Nullable String classIri,
            boolean keyEvidence,
            @Nullable ProfileRunSummary run,
            List<StoredColumnProfile> columns) {}

    /**
     * What the run that produced a generation observed (V51, UI audit J3-F10).
     *
     * @param rowCount  rows the run read; zero when the snapshot was empty
     * @param elapsedMs how long the profiling sidecar took
     * @param excluded  columns with nothing to measure (every value NULL) — no profile exists for them
     * @param errors    columns whose measurement failed — nothing is stored for them either
     */
    public record ProfileRunSummary(long rowCount, long elapsedMs, Instant profiledAt,
                                    List<ColumnNoteDto> excluded, List<ColumnNoteDto> errors) {
        static ProfileRunSummary from(ProfileRun run) {
            return new ProfileRunSummary(run.rowCount(), run.elapsedMillis(), run.profiledAt(),
                    run.excluded().stream().map(n -> new ColumnNoteDto(n.column(), n.reason())).toList(),
                    run.errors().stream().map(n -> new ColumnNoteDto(n.column(), n.reason())).toList());
        }
    }

    /** A column and why it carries no profile. */
    public record ColumnNoteDto(String column, String reason) {}

    /**
     * One stored column profile, as the Profile tab renders it.
     *
     * <p>{@code valueHashSample} is left out on purpose: it is freyja's bottom-k of value hashes,
     * input to the exact join score and meaningless to read. {@code emptyColumn}/{@code
     * binaryColumn} are {@code ColumnProfile.isEmpty}/{@code isBinary}, renamed because a record
     * component called {@code isEmpty} is also a bean-style getter for a property called {@code
     * empty}, and a wire name should not depend on which of the two the serializer picks.
     */
    public record StoredColumnProfile(
            String columnName,
            int columnIndex,
            String sourceType,
            long cardinality,
            @Nullable Double entropy,
            double uniqueness,
            double incompleteness,
            double frequencyAvg,
            long frequencyMin,
            long frequencyMax,
            double frequencySd,
            double frequencyIqr,
            double valPctMin,
            double valPctMax,
            double valPctStd,
            double constancy,
            int lenMaxWord,
            int lenMinWord,
            double lenAvgWord,
            long numberWords,
            int wordsCntMax,
            int wordsCntMin,
            double wordsCntAvg,
            double wordsCntSd,
            @Nullable String firstWord,
            @Nullable String lastWord,
            boolean emptyColumn,
            boolean binaryColumn,
            List<String> commonValues,
            List<String> commonValuesSoundex) {

        static StoredColumnProfile from(ColumnProfile c) {
            return new StoredColumnProfile(
                    c.columnName(), c.columnIndex(), c.sourceType(),
                    c.cardinality(), c.entropy(), c.uniqueness(), c.incompleteness(),
                    c.frequencyAvg(), c.frequencyMin(), c.frequencyMax(), c.frequencySd(), c.frequencyIqr(),
                    c.valPctMin(), c.valPctMax(), c.valPctStd(), c.constancy(),
                    c.lenMaxWord(), c.lenMinWord(), c.lenAvgWord(),
                    c.numberWords(), c.wordsCntMax(), c.wordsCntMin(), c.wordsCntAvg(), c.wordsCntSd(),
                    c.firstWord(), c.lastWord(),
                    c.isEmpty(), c.isBinary(),
                    c.commonValues(), c.commonValuesSoundex());
        }
    }

    /**
     * What a create-with-file answers: the dataset as it stands — {@code PENDING},
     * because bootstrapping now runs as a job — plus the id of that job, so the
     * caller can watch the real thing instead of guessing when it is done.
     *
     * <p>Same field names as {@link DatasetResponse} plus {@code bootstrapJobId},
     * so a client that ignores the job id still reads it as a plain dataset.
     */
    public record DatasetCreatedResponse(
            UUID id,
            UUID repositoryId,
            String name,
            String description,
            String snapshotId,
            DatasetStatus bootstrapStatus,
            UUID bootstrapJobId,
            @Nullable String displayLabel
    ) {
        public static DatasetCreatedResponse from(DatasetRegistration registration) {
            Dataset d = registration.dataset();
            return new DatasetCreatedResponse(
                d.id(),
                d.repositoryId(),
                d.name(),
                d.description(),
                d.snapshotId(),
                d.bootstrapStatus(),
                registration.bootstrapJobId(),
                d.displayLabel()
            );
        }
    }
}
