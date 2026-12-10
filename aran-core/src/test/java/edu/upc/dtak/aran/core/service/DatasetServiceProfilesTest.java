package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.domain.ColumnProfiles;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ProfileRun;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * J3-F1: the Profile tab reads the column profiles a dataset already has — bootstrap persists
 * them — instead of claiming there are none and inviting a re-run.
 */
class DatasetServiceProfilesTest {

    private final DatasetRepository datasetRepository = mock(DatasetRepository.class);
    private final DataRepositoryService repositoryService = mock(DataRepositoryService.class);

    private final UUID tenantId = UUID.randomUUID();
    private final UUID projectId = UUID.randomUUID();
    private final UUID repositoryId = UUID.randomUUID();
    private final UUID datasetId = UUID.randomUUID();
    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "subject", tenantId, TenantRole.MEMBER);

    private DatasetService service() {
        return DatasetServiceFixture.over(datasetRepository, repositoryService, mock(LakeClient.class)).build();
    }

    private static ColumnProfile profile(String column, String subject) {
        return ColumnProfiles.column(column).cardinality(10L).uniqueness(1.0).subject(subject).build();
    }

    @Test
    @DisplayName("returns every stored profile generation of the dataset, after checking the caller may see the repository")
    void returnsStoredProfiles() {
        List<ColumnProfile> stored = List.of(
                profile("id", ColumnProfile.SUBJECT_SNAPSHOT),
                profile("id", ColumnProfile.SUBJECT_HARVESTED));
        when(datasetRepository.findById(any(TenantContext.class), eq(datasetId))).thenReturn(Optional.of(
                new Dataset(datasetId, repositoryId, "orders", "", "snap-1", stored)));

        assertThat(service().storedProfiles(caller, projectId, repositoryId, datasetId).columns())
                .extracting(ColumnProfile::subject)
                .containsExactly(ColumnProfile.SUBJECT_SNAPSHOT, ColumnProfile.SUBJECT_HARVESTED);
        verify(repositoryService).getRepository(caller, projectId, repositoryId,
                edu.upc.dtak.aran.core.identity.ProjectAccess.Need.READ);
    }

    @Test
    @DisplayName("stored profiles come with the runs that made them, read for the dataset the path names (J3-F10)")
    void returnsTheRunsBesideTheProfiles() {
        List<ColumnProfile> stored = List.of(profile("id", ColumnProfile.SUBJECT_SNAPSHOT));
        ProfileRun run = new ProfileRun(datasetId, ColumnProfile.SUBJECT_SNAPSHOT, null, 40, 1200,
                java.time.Instant.parse("2026-10-01T10:00:00Z"),
                List.of(new ProfileRun.ColumnNote("fax", "every value is NULL")), List.of());
        when(datasetRepository.findById(any(TenantContext.class), eq(datasetId))).thenReturn(Optional.of(
                new Dataset(datasetId, repositoryId, "orders", "", "snap-1", stored)));
        when(datasetRepository.findProfileRuns(any(TenantContext.class), eq(datasetId))).thenReturn(List.of(run));

        DatasetService.StoredProfiles profiles = service().storedProfiles(caller, projectId, repositoryId, datasetId);

        assertThat(profiles.columns()).extracting(ColumnProfile::columnName).containsExactly("id");
        assertThat(profiles.runs()).containsExactly(run);
        verify(repositoryService).getRepository(caller, projectId, repositoryId,
                edu.upc.dtak.aran.core.identity.ProjectAccess.Need.READ);
    }

    @Test
    @DisplayName("another repository's dataset has no runs to read either")
    void aDatasetOfAnotherRepositoryHasNoRunsToRead() {
        when(datasetRepository.findById(any(TenantContext.class), eq(datasetId))).thenReturn(Optional.of(
                new Dataset(datasetId, UUID.randomUUID(), "orders", "", "snap-1", List.of())));

        assertThatThrownBy(() -> service().storedProfiles(caller, projectId, repositoryId, datasetId))
                .isInstanceOf(ResourceNotFoundException.class);
        org.mockito.Mockito.verify(datasetRepository, org.mockito.Mockito.never())
                .findProfileRuns(any(TenantContext.class), any());
    }

    @Test
    @DisplayName("a dataset id from another repository is not found — the path's repository is not decoration")
    void refusesADatasetOfAnotherRepository() {
        when(datasetRepository.findById(any(TenantContext.class), eq(datasetId))).thenReturn(Optional.of(
                new Dataset(datasetId, UUID.randomUUID(), "orders", "", "snap-1",
                        List.of(profile("id", ColumnProfile.SUBJECT_SNAPSHOT)))));

        assertThatThrownBy(() -> service().storedProfiles(caller, projectId, repositoryId, datasetId))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("an unknown dataset is not found")
    void refusesAnUnknownDataset() {
        when(datasetRepository.findById(any(TenantContext.class), eq(datasetId))).thenReturn(Optional.empty());

        assertThatThrownBy(() -> service().storedProfiles(caller, projectId, repositoryId, datasetId))
                .isInstanceOf(ResourceNotFoundException.class);
    }
}
