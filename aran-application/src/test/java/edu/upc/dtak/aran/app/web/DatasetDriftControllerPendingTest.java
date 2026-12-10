package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.PendingDatasetVersion;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.operator.Operator;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.operator.OperatorRequest;
import edu.upc.dtak.aran.core.operator.OperatorResult;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.service.DatasetVersionService;
import edu.upc.dtak.aran.core.service.SchemaDriftService;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * J2-F23: "Review changes" on a dataset holding a new version reviews THAT version — the dataset's
 * own copy is where its baseline came from, so checking it would report nothing while a decision
 * waits.
 */
@DisplayName("GET …/drift — checks the version held for review when there is one (J2-F23)")
class DatasetDriftControllerPendingTest {

    private final DatasetVersionService versions = mock(DatasetVersionService.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final List<OperatorRequest> sent = new ArrayList<>();
    private MockMvc mvc;

    private final UUID projectId = UUID.randomUUID();
    private final UUID repositoryId = UUID.randomUUID();
    private final UUID datasetId = UUID.randomUUID();

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(
                new AuthenticatedUser(UUID.randomUUID(), "sub", UUID.randomUUID(), TenantRole.MEMBER));
        Operator bootstrapping = new Operator() {
            @Override public String getOperatorId() {
                return "bootstrapping";
            }

            @Override public String getDisplayName() {
                return "recording";
            }

            @Override public OperatorResult execute(OperatorRequest request) {
                sent.add(request);
                return OperatorResult.success(Map.of("driftReport",
                        "{\"datasetId\":\"" + datasetId + "\",\"baselineHash\":\"a\",\"candidateHash\":\"b\",\"impacts\":[]}"));
            }
        };
        mvc = MockMvcBuilders.standaloneSetup(new DatasetDriftController(mock(SchemaDriftService.class),
                        mock(DataRepositoryService.class), new OperatorOrchestrator(List.of(bootstrapping)),
                        currentUser, new ObjectMapper(), versions,
                        mock(edu.upc.dtak.aran.core.service.DatasetService.class)))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    @Test
    @DisplayName("with a version held, the check reads its snapshot and its file name")
    void aHeldVersionIsChecked() throws Exception {
        when(versions.pendingVersion(any(), eq(projectId), eq(repositoryId), eq(datasetId))).thenReturn(Optional.of(
                new PendingDatasetVersion(datasetId, UUID.randomUUID(), "snap-held", "acm_v2.csv", Instant.now(), null)));

        mvc.perform(get("/api/projects/{p}/repositories/{r}/datasets/{d}/drift", projectId, repositoryId, datasetId))
                .andExpect(status().isOk());

        assertThat(sent).singleElement().satisfies(r -> {
            assertThat(r.operation()).isEqualTo("drift-check");
            assertThat(r.parameters()).containsEntry("candidateSnapshotId", "snap-held")
                    .containsEntry("filenameHint", "acm_v2.csv");
        });
    }

    @Test
    @DisplayName("with none held, it checks the dataset's own copy as before")
    void noHeldVersionChecksTheCopy() throws Exception {
        when(versions.pendingVersion(any(), any(), any(), any())).thenReturn(Optional.empty());

        mvc.perform(get("/api/projects/{p}/repositories/{r}/datasets/{d}/drift", projectId, repositoryId, datasetId))
                .andExpect(status().isOk());

        assertThat(sent).singleElement().satisfies(r ->
                assertThat(r.parameters()).doesNotContainKey("candidateSnapshotId"));
    }
}
