package edu.upc.dtak.aran.app.web;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.delete;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.ConflictException;
import edu.upc.dtak.aran.core.service.DatasetVersionService;
import java.time.Instant;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/** The new-version routes (J2-F23) over HTTP: status codes, bodies, and refusals as 409 with their codes. */
@DisplayName("…/datasets/{id}/versions — upload, read, apply and discard a held version (J2-F23)")
class DatasetVersionControllerTest {

    private final DatasetVersionService versions = mock(DatasetVersionService.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private MockMvc mvc;

    private final UUID projectId = UUID.randomUUID();
    private final UUID repositoryId = UUID.randomUUID();
    private final UUID datasetId = UUID.randomUUID();
    private final String base = "/api/projects/{p}/repositories/{r}/datasets/{d}/versions";

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(
                new AuthenticatedUser(UUID.randomUUID(), "sub", UUID.randomUUID(), TenantRole.MEMBER));
        mvc = MockMvcBuilders.standaloneSetup(new DatasetVersionController(versions, currentUser))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    private Job job() {
        return Job.pending(UUID.randomUUID(), UUID.randomUUID(), projectId, "dataset:version", Map.of(), null,
                Instant.now());
    }

    @Test
    @DisplayName("an upload answers 202 with the job, and hands the service the file's own name as the format hint")
    void uploadIs202() throws Exception {
        Job job = job();
        when(versions.uploadVersion(any(), eq(projectId), eq(repositoryId), eq(datasetId), any(), eq("text/csv"),
                eq("acm_v2.csv"))).thenReturn(job);

        mvc.perform(multipart(base, projectId, repositoryId, datasetId)
                        .file(new MockMultipartFile("file", "acm_v2.csv", "text/csv", "a,b\n1,2\n".getBytes())))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.jobId").value(job.id().toString()));
    }

    @Test
    @DisplayName("a refused upload is a 409 carrying its errorCode")
    void aRefusedUploadIs409() throws Exception {
        when(versions.uploadVersion(any(), any(), any(), any(), any(), any(), any()))
                .thenThrow(new ConflictException(DatasetVersionService.DATASET_HAS_UPSTREAM,
                        "'orders' is copied from an upstream. Use Refresh now instead."));

        mvc.perform(multipart(base, projectId, repositoryId, datasetId)
                        .file(new MockMultipartFile("file", "x.csv", "text/csv", "a\n".getBytes())))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value(DatasetVersionService.DATASET_HAS_UPSTREAM));
    }

    @Test
    @DisplayName("the held version reads back with its file and time; none held is a 404")
    void pendingReadsBack() throws Exception {
        Instant at = Instant.parse("2026-10-01T10:00:00Z");
        when(versions.pendingVersion(any(), eq(projectId), eq(repositoryId), eq(datasetId))).thenReturn(Optional.of(
                new PendingDatasetVersion(datasetId, UUID.randomUUID(), "snap-held", "acm_v2.csv", at, null)));

        mvc.perform(get(base + "/pending", projectId, repositoryId, datasetId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.filename").value("acm_v2.csv"))
                .andExpect(jsonPath("$.snapshotId").doesNotExist());

        when(versions.pendingVersion(any(), any(), any(), any())).thenReturn(Optional.empty());
        mvc.perform(get(base + "/pending", projectId, repositoryId, datasetId))
                .andExpect(status().isNotFound());
    }

    @Test
    @DisplayName("apply answers 202 with its job; with nothing held, 409 NO_PENDING_VERSION")
    void applyIs202Or409() throws Exception {
        Job job = job();
        when(versions.applyPendingVersion(any(), eq(projectId), eq(repositoryId), eq(datasetId))).thenReturn(job);
        mvc.perform(post(base + "/pending/apply", projectId, repositoryId, datasetId))
                .andExpect(status().isAccepted())
                .andExpect(jsonPath("$.jobId").value(job.id().toString()));

        when(versions.applyPendingVersion(any(), any(), any(), any())).thenThrow(new ConflictException(
                DatasetVersionService.NO_PENDING_VERSION, "nothing waits"));
        mvc.perform(post(base + "/pending/apply", projectId, repositoryId, datasetId))
                .andExpect(status().isConflict())
                .andExpect(jsonPath("$.errorCode").value(DatasetVersionService.NO_PENDING_VERSION));
    }

    @Test
    @DisplayName("discard answers 204")
    void discardIs204() throws Exception {
        mvc.perform(delete(base + "/pending", projectId, repositoryId, datasetId))
                .andExpect(status().isNoContent());
        verify(versions).discardPendingVersion(any(), eq(projectId), eq(repositoryId), eq(datasetId));

        doThrow(new ConflictException(DatasetVersionService.NO_PENDING_VERSION, "nothing waits"))
                .when(versions).discardPendingVersion(any(), any(), any(), any());
        mvc.perform(delete(base + "/pending", projectId, repositoryId, datasetId))
                .andExpect(status().isConflict());
    }
}
