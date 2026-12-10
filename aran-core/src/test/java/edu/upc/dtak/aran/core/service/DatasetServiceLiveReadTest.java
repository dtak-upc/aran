package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyMap;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.DataRepository;
import edu.upc.dtak.aran.core.domain.Dataset;
import edu.upc.dtak.aran.core.domain.DatasetRegistration;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.DatasetStatus;
import edu.upc.dtak.aran.core.domain.IcebergRestRepository;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.domain.ObjectStorageRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * Audit J2-F8, server half: "Read live" registers a table with no file. For an Iceberg REST
 * catalog that registration used to start no bootstrap at all, so the dataset sat with no schema
 * and no query could reach it. It now starts one, as a federated relational table's does; object
 * storage — which also resolves FEDERATED with no copy — has no live bootstrap path (V35) and keeps
 * the plain registration.
 */
@DisplayName("DatasetService.registerDatasetForLiveRead — an Iceberg table read live is bootstrapped (J2-F8)")
class DatasetServiceLiveReadTest {

    private final DatasetRepository datasetRepository = mock(DatasetRepository.class);
    private final DataRepositoryService repositoryService = mock(DataRepositoryService.class);
    private final JobService jobService = mock(JobService.class);

    private final UUID tenantId = UUID.randomUUID();
    private final UUID projectId = UUID.randomUUID();
    private final UUID repositoryId = UUID.randomUUID();
    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "subject", tenantId, TenantRole.MEMBER);

    private DatasetService service() {
        return DatasetServiceFixture.over(datasetRepository, repositoryService, mock(LakeClient.class))
                .jobService(jobService)
                .build();
    }

    private void given(DataRepository repository) {
        when(repositoryService.getRepository(eq(caller), eq(projectId), eq(repositoryId),
                any())).thenReturn(repository);
        when(datasetRepository.save(any(), any())).thenAnswer(inv -> inv.getArgument(1));
        when(datasetRepository.findById(any(), any())).thenReturn(Optional.empty());
        when(jobService.submit(any(), any(), any(), anyMap(), any(), any(), any())).thenAnswer(inv -> Job.pending(
                UUID.randomUUID(), tenantId, projectId, inv.getArgument(2), inv.getArgument(3), null, Instant.now()));
    }

    private Dataset table(String name) {
        return new Dataset(UUID.randomUUID(), repositoryId, name, "");
    }

    @Test
    @DisplayName("an Iceberg table registered to read live is saved PENDING and its bootstrap job is started")
    void icebergLiveReadStartsABootstrap() {
        given(new IcebergRestRepository(repositoryId, projectId, tenantId, "lakehouse", "",
                "http://catalog:8181", "wh", null, "S3", null, null, null, null));

        DatasetRegistration registered = service().registerDatasetForLiveRead(
                caller, projectId, repositoryId, table("db.researchers"));

        assertThat(registered.bootstrapJobId()).isNotNull();
        assertThat(registered.dataset().bootstrapStatus()).isEqualTo(DatasetStatus.PENDING);
        verify(jobService).submit(any(), eq(projectId), eq("dataset:bootstrap"), anyMap(), any(), any(), any());
    }

    @Test
    @DisplayName("an object-storage name with no file stays a plain registration — there is no live bootstrap for it")
    void objectStorageKeepsThePlainRegistration() {
        given(new ObjectStorageRepository(repositoryId, projectId, tenantId, "bucket", "",
                "S3", null, "data", "ak", "sk", "us-east-1"));

        DatasetRegistration registered = service().registerDatasetForLiveRead(
                caller, projectId, repositoryId, table("events.parquet"));

        assertThat(registered.bootstrapJobId()).isNull();
        verify(jobService, never()).submit(any(), any(), any(), anyMap(), any(), any(), any());
    }
}
