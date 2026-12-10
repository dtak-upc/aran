package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * UI-OD8 (audit J2-F6): a dataset's name is its identifier — a dataset read live names its source
 * table with it, and every class and property IRI is minted from it — so it does not change after
 * registration. Renaming a live dataset is refused as it was in Tier A ({@code
 * LIVE_DATASET_RENAME}); since C3 an upload's identifier is refused too ({@code
 * DATASET_IDENTIFIER_IMMUTABLE}), because the display label is the thing a person renames.
 */
@DisplayName("DatasetService — the identifier is immutable, the display label is free (UI-OD8)")
class DatasetServiceRenameTest {

    private final DatasetRepository datasetRepository = mock(DatasetRepository.class);
    private final DataRepositoryService repositoryService = mock(DataRepositoryService.class);

    private final UUID tenantId = UUID.randomUUID();
    private final UUID projectId = UUID.randomUUID();
    private final UUID repositoryId = UUID.randomUUID();
    private final UUID datasetId = UUID.randomUUID();
    /** A repository of the caller's project the dataset does not belong to. */
    private final UUID otherRepositoryId = UUID.randomUUID();
    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "subject", tenantId, TenantRole.MEMBER);

    private DatasetService service() {
        return DatasetServiceFixture.over(datasetRepository, repositoryService, mock(LakeClient.class)).build();
    }

    private void given(DataRepository repository, String currentName) {
        when(repositoryService.getRepository(eq(caller), eq(projectId), eq(repositoryId),
                any())).thenReturn(repository);
        when(datasetRepository.findById(any(), eq(datasetId))).thenReturn(Optional.of(new Dataset(
                datasetId, repositoryId, currentName, "old description", null, List.of(), null,
                DatasetStatus.READY)));
        when(datasetRepository.save(any(), any())).thenAnswer(inv -> inv.getArgument(1));
    }

    private Dataset edit(String name, String description) {
        return new Dataset(datasetId, repositoryId, name, description, null, List.of(), null, null);
    }

    private Dataset edit(String name, String description, String label) {
        return new Dataset(datasetId, repositoryId, name, description, null, List.of(), null, null, label);
    }

    private FileSystemRepository uploads() {
        return new FileSystemRepository(repositoryId, projectId, tenantId, "files", "");
    }

    private RelationalDatabaseRepository federatedPostgres() {
        return new RelationalDatabaseRepository(repositoryId, projectId, tenantId, "warehouse", "",
                "POSTGRESQL", "db.internal", 5432, "sales", "aran", "pw", "public", true);
    }

    @Test
    @DisplayName("renaming a dataset read live is refused with LIVE_DATASET_RENAME, and nothing is saved")
    void renamingALiveDatasetIsRefused() {
        given(federatedPostgres(), "orders");

        assertThatThrownBy(() -> service().updateDataset(caller, projectId, repositoryId, edit("orders_v2", "x")))
                .isInstanceOfSatisfying(ConflictException.class, e -> {
                    assertThat(e.errorCode()).isEqualTo(DatasetService.LIVE_DATASET_RENAME);
                    assertThat(e.getMessage()).contains("orders").contains("read live");
                });
        verify(datasetRepository, never()).save(any(), any());
    }

    @Test
    @DisplayName("a live dataset's description can still be edited — only the name is its table")
    void aLiveDatasetsDescriptionStillSaves() {
        given(federatedPostgres(), "orders");

        Dataset saved = service().updateDataset(caller, projectId, repositoryId, edit("orders", "new words"));

        assertThat(saved.description()).isEqualTo("new words");
    }

    @Test
    @DisplayName("a dataset edited through a repository it does not belong to is not found — the guard reads the dataset's own repository")
    void aDatasetEditedThroughAnotherRepositoryIsNotFound() {
        // Review UA5 round 2: the live-rename guard resolved access against the repository named
        // in the URL. Naming an upload repository answered MATERIALIZED, and the live dataset was
        // renamed. The dataset must belong to the repository the path names — and so, through
        // getRepository's own check, to a project the caller can see.
        given(federatedPostgres(), "orders");
        when(repositoryService.getRepository(eq(caller), eq(projectId), eq(otherRepositoryId),
                any())).thenReturn(
                new FileSystemRepository(otherRepositoryId, projectId, tenantId, "files", ""));

        assertThatThrownBy(() -> service().updateDataset(caller, projectId, otherRepositoryId, edit("orders_v2", "x")))
                .isInstanceOf(ResourceNotFoundException.class);
        verify(datasetRepository, never()).save(any(), any());
    }

    @Test
    @DisplayName("an upload's identifier is refused too — DATASET_IDENTIFIER_IMMUTABLE, nothing saved, the label named as the way")
    void anUploadsIdentifierIsImmutable() {
        // Until C3 this went through and the next re-bootstrap re-minted every IRI under the new
        // name, held as BREAKING drift (d1-schema-drift used it as its drift trigger).
        given(uploads(), "acm");

        assertThatThrownBy(() -> service().updateDataset(caller, projectId, repositoryId, edit("acm-renamed", "x")))
                .isInstanceOfSatisfying(ConflictException.class, e -> {
                    assertThat(e.errorCode()).isEqualTo(DatasetService.DATASET_IDENTIFIER_IMMUTABLE);
                    assertThat(e.getMessage()).contains("acm").contains("display label");
                });
        verify(datasetRepository, never()).save(any(), any());
        verify(datasetRepository, never()).relabel(any(), any(), any());
    }

    @Test
    @DisplayName("a label is set through relabel, trimmed, and the identifier stays as it was")
    void aLabelIsSetThroughRelabel() {
        given(uploads(), "acm");
        when(datasetRepository.relabel(any(), eq(datasetId), eq("ACM papers (2026)"))).thenReturn(Optional.of(
                new Dataset(datasetId, repositoryId, "acm", "x", null, List.of(), null, DatasetStatus.READY,
                        "ACM papers (2026)")));

        Dataset saved = service().updateDataset(caller, projectId, repositoryId,
                edit("acm", "x", "  ACM papers (2026)  "));

        assertThat(saved.name()).isEqualTo("acm");
        assertThat(saved.displayLabel()).isEqualTo("ACM papers (2026)");
        assertThat(saved.shownName()).isEqualTo("ACM papers (2026)");
        verify(datasetRepository).relabel(any(), eq(datasetId), eq("ACM papers (2026)"));
    }

    @Test
    @DisplayName("a live dataset can be relabelled — its label is not its table")
    void aLiveDatasetCanBeRelabelled() {
        given(federatedPostgres(), "orders");
        when(datasetRepository.relabel(any(), eq(datasetId), eq("Orders (prod)"))).thenReturn(Optional.of(
                new Dataset(datasetId, repositoryId, "orders", "x", null, List.of(), null, DatasetStatus.READY,
                        "Orders (prod)")));

        Dataset saved = service().updateDataset(caller, projectId, repositoryId, edit("orders", "x", "Orders (prod)"));

        assertThat(saved.shownName()).isEqualTo("Orders (prod)");
    }

    @Test
    @DisplayName("a blank label clears it: the identifier shows again")
    void aBlankLabelClearsIt() {
        given(uploads(), "acm");
        when(datasetRepository.findById(any(), eq(datasetId))).thenReturn(Optional.of(new Dataset(
                datasetId, repositoryId, "acm", "x", null, List.of(), null, DatasetStatus.READY, "ACM papers")));
        when(datasetRepository.relabel(any(), eq(datasetId), eq(null))).thenReturn(Optional.of(
                new Dataset(datasetId, repositoryId, "acm", "x", null, List.of(), null, DatasetStatus.READY, null)));

        Dataset saved = service().updateDataset(caller, projectId, repositoryId, edit("acm", "x", "   "));

        assertThat(saved.shownName()).isEqualTo("acm");
        verify(datasetRepository).relabel(any(), eq(datasetId), eq(null));
    }
}
