package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.FileSystemRepository;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

/**
 * UI audit J8-F2 (UI Tier C7): the workspace's dataset list is one read over every visible
 * repository, not one per repository — and lists them the same way twice.
 */
class DatasetServiceVisibleDatasetsTest {

    private final DatasetRepository datasetRepository = mock(DatasetRepository.class);
    private final DataRepositoryService repositoryService = mock(DataRepositoryService.class);

    private final UUID tenantId = UUID.randomUUID();
    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "subject", tenantId, TenantRole.MEMBER);

    private DatasetService service() {
        return DatasetServiceFixture.over(datasetRepository, repositoryService, mock(LakeClient.class)).build();
    }

    private DataRepository repository(String name) {
        return new FileSystemRepository(UUID.randomUUID(), UUID.randomUUID(), tenantId, name, "");
    }

    @Test
    @DisplayName("reads every visible repository's datasets in one call, grouped in the repositories' order")
    void oneReadInRepositoryOrder() {
        DataRepository first = repository("first");
        DataRepository second = repository("second");
        when(repositoryService.listVisibleRepositories(caller)).thenReturn(List.of(first, second));
        Dataset b = new Dataset(UUID.randomUUID(), second.id(), "b.csv", "", "s2");
        Dataset a = new Dataset(UUID.randomUUID(), first.id(), "a.csv", "", "s1");
        // The adapter's IN query promises no order across repositories.
        when(datasetRepository.findAllByRepositories(any(TenantContext.class), anyCollection()))
                .thenReturn(List.of(b, a));

        List<DatasetService.ListedDataset> listed = service().listVisibleDatasets(caller);

        assertThat(listed).extracting(l -> l.dataset().name()).containsExactly("a.csv", "b.csv");
        assertThat(listed).extracting(l -> l.repository().name()).containsExactly("first", "second");
        verify(datasetRepository).findAllByRepositories(any(TenantContext.class),
                eq(List.of(first.id(), second.id())));
        verify(datasetRepository, never()).findAllByRepository(any(TenantContext.class), any(UUID.class));
    }

    @Test
    @DisplayName("a row whose repository is not visible to the caller is never listed")
    void dropsRowsOutsideTheVisibleRepositories() {
        DataRepository mine = repository("mine");
        when(repositoryService.listVisibleRepositories(caller)).thenReturn(List.of(mine));
        when(datasetRepository.findAllByRepositories(any(TenantContext.class), anyCollection()))
                .thenReturn(List.of(
                        new Dataset(UUID.randomUUID(), mine.id(), "mine.csv", "", "s1"),
                        new Dataset(UUID.randomUUID(), UUID.randomUUID(), "stray.csv", "", "s2")));

        assertThat(service().listVisibleDatasets(caller))
                .extracting(l -> l.dataset().name())
                .containsExactly("mine.csv");
    }
}
