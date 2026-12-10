package edu.upc.dtak.aran.core.domain;

import java.util.ArrayList;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

import edu.upc.dtak.aran.core.domain.DatasetStatus;

/**
 * A dataset is a logical artifact belonging to a data repository that provides data.
 *
 * <p>There is deliberately no {@code wrapper} component. One existed until 2026-08-16, holding
 * the flat SELECT {@code WrapperGenerator} produced at bootstrap, and nothing ever executed it:
 * the query engine runs {@code nx:wrapperSql} from the schema graph, and a user edits
 * {@code ModelSource.wrapperSql}. It was deprecated rather than deleted because it was
 * simultaneously a JPA column and a wire field; pre-release, with no consumer to keep
 * compatible, that reason expired. Of the three fields once called wrapper, two remain.
 *
 * <p>There is likewise no {@code denialConstraints} component (dropped 2026-08-26, Flyway V35,
 * on the same precedent). A row-level LIMA modal wrote it and nothing read it: enforcement
 * compiles {@code ModelConstraint} rows into the {@code u_}/{@code int_} views, so a constraint
 * that landed here was reported saved and then silently ignored. Denial constraints belong to an
 * integrated class, not to a dataset — which is the shape {@code ModelConstraint} already has.
 *
 * <p><b>{@code name} is the dataset's identifier and does not change after registration</b>
 * (UI-OD8, audit J2-F6). {@code BootstrapEngine} mints every class and property IRI from it and a
 * dataset read live names its source table with it, so a rename either re-minted the source graph
 * or pointed every query at a table that does not exist. What a person reads and edits is
 * {@code displayLabel} (V50), null when none was given — {@link #shownName()} is the one rule for
 * which of the two a screen shows.
 *
 * <p>{@code displayLabel} is read from the store with the row, but {@code DatasetRepository.save}
 * writes it only when it inserts one: a background job that saves a copy of the row it read (a
 * bootstrap, a profile, a harvest) must not put back the label it read over one a person changed
 * meanwhile. {@code DatasetRepository.relabel} is the only writer after that, which is also why
 * the {@code with…} copies (and the eight-component constructor under them) leave it null — never
 * use one to build a row that is about to be inserted.
 */
@NullMarked
public record Dataset(
        UUID id,
        UUID repositoryId,
        String name,
        String description,
        @Nullable String snapshotId,
        List<ColumnProfile> columns,
        @Nullable String graphJson,
        @Nullable DatasetStatus bootstrapStatus,
        @Nullable String displayLabel
) {
    /** The longest display label the store keeps ({@code dataset.display_label}, V50). */
    public static final int MAX_DISPLAY_LABEL = 200;

    public Dataset {
        if (name == null || name.isBlank()) {
            throw new IllegalArgumentException("dataset name must not be blank");
        }
        if (description == null) {
            throw new IllegalArgumentException("dataset description must not be null (use \"\")");
        }
        columns = List.copyOf(columns);
        displayLabel = normalizeLabel(displayLabel);
    }

    /** A copy of a row, carrying no label: {@code save} keeps the stored one (see the class note). */
    public Dataset(UUID id, UUID repositoryId, String name, String description, @Nullable String snapshotId,
                   List<ColumnProfile> columns, @Nullable String graphJson, @Nullable DatasetStatus bootstrapStatus) {
        this(id, repositoryId, name, description, snapshotId, columns, graphJson, bootstrapStatus, null);
    }

    public Dataset(UUID id, UUID repositoryId, String name, String description) {
        this(id, repositoryId, name, description, null, List.of(), null, null);
    }

    public Dataset(UUID id, UUID repositoryId, String name, String description, @Nullable String snapshotId) {
        this(id, repositoryId, name, description, snapshotId, List.of(), null, null);
    }

    public Dataset(UUID id, UUID repositoryId, String name, String description, @Nullable String snapshotId, List<ColumnProfile> columns) {
        this(id, repositoryId, name, description, snapshotId, columns, null, null);
    }

    public Dataset(UUID id, UUID repositoryId, String name, String description, @Nullable String snapshotId, List<ColumnProfile> columns, @Nullable String graphJson) {
        this(id, repositoryId, name, description, snapshotId, columns, graphJson, null);
    }

    /** A copy of this row pointing at another snapshot, carrying no label (see the class note). */
    public Dataset withSnapshotId(@Nullable String snapshotId) {
        return new Dataset(id, repositoryId, name, description, snapshotId, columns, graphJson, bootstrapStatus);
    }

    /** A copy of this row in another bootstrap status, carrying no label (see the class note). */
    public Dataset withBootstrapStatus(@Nullable DatasetStatus bootstrapStatus) {
        return new Dataset(id, repositoryId, name, description, snapshotId, columns, graphJson, bootstrapStatus);
    }

    /** A copy of this row with another description, carrying no label (see the class note). */
    public Dataset withDescription(String description) {
        return new Dataset(id, repositoryId, name, description, snapshotId, columns, graphJson, bootstrapStatus);
    }

    /**
     * A copy of this row with a newly written source graph and the status that goes with it,
     * carrying no label (see the class note).
     */
    public Dataset withGraph(@Nullable String graphJson, @Nullable DatasetStatus bootstrapStatus) {
        return new Dataset(id, repositoryId, name, description, snapshotId, columns, graphJson, bootstrapStatus);
    }

    /**
     * This row with one profile generation replaced: every profile whose ({@code subject},
     * {@code classIri}) differs is kept, and that generation's own previous rows give way to
     * {@code fresh}, so a re-profile does not accumulate. A copy, carrying no label (see the class
     * note).
     *
     * <p>Merge, never replace: {@code DatasetRepository.save} rebuilds the whole column collection
     * from {@link #columns()}, so a copy holding only one batch would wipe every other generation
     * the dataset has — the SNAPSHOT baseline from bootstrap, another class's WRAPPER_OUTPUT on a
     * multi-class dataset, the HARVESTED estimates.
     *
     * <p>Known limitation (V33), deliberately not fixed here: the key has no wrapper-text or
     * draft-version dimension. A compile that edits a class's wrapper and profiles it without
     * promoting the draft overwrites the same (dataset, WRAPPER_OUTPUT, classIri) rows the active
     * catalog reads its cost evidence from, since {@code MappingCatalogOperator} has no notion of
     * which version produced the profiles it finds. That is cost-input staleness only — a plan can
     * go stale, a query never returns wrong rows, because the wrapper SQL still comes from the
     * active graph — and closing it needs a versioned key or moving the trigger to promotion.
     */
    public Dataset withProfileGeneration(String subject, @Nullable String classIri,
                                         List<ColumnProfile> fresh) {
        List<ColumnProfile> merged = new ArrayList<>();
        for (ColumnProfile existing : columns) {
            boolean sameGeneration = subject.equals(existing.subject())
                    && Objects.equals(classIri, existing.classIri());
            if (!sameGeneration) {
                merged.add(existing);
            }
        }
        merged.addAll(fresh);
        return new Dataset(id, repositoryId, name, description, snapshotId, merged, graphJson,
                bootstrapStatus);
    }

    /** What a screen calls this dataset: its label when it has one, its identifier otherwise. */
    public String shownName() {
        return displayLabel != null ? displayLabel : name;
    }

    /**
     * A label as stored: trimmed, and blank meaning none — so "clear the label" and "never had one"
     * are one state, and a label of spaces cannot hide the identifier behind nothing.
     *
     * @throws IllegalArgumentException when longer than {@link #MAX_DISPLAY_LABEL}
     */
    public static @Nullable String normalizeLabel(@Nullable String label) {
        if (label == null) {
            return null;
        }
        String trimmed = label.strip();
        if (trimmed.isEmpty()) {
            return null;
        }
        if (trimmed.length() > MAX_DISPLAY_LABEL) {
            throw new IllegalArgumentException(
                    "a display label is at most " + MAX_DISPLAY_LABEL + " characters");
        }
        return trimmed;
    }
}
