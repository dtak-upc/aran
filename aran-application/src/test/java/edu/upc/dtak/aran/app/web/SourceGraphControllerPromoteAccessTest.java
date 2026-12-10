package edu.upc.dtak.aran.app.web;

import static org.hamcrest.Matchers.containsString;
import static org.hamcrest.Matchers.not;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.DataRepositoryRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.GraphStore;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.IntegrationModelService;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import java.time.Instant;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * The Schema versions page's promote ({@code POST /api/graph/promote/{id}}) promotes a draft into
 * the live schema of the project its version row belongs to, so only that project's editors may.
 * A caller who cannot read the project is told the version does not exist. No Spring context, no
 * Docker.
 */
@DisplayName("POST /api/graph/promote/{id} — only the version's project's editors promote its draft")
class SourceGraphControllerPromoteAccessTest {

    private final IntegrationModelService modelService = mock(IntegrationModelService.class);
    private final ProjectAccess projectAccess = mock(ProjectAccess.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private final GraphVersionPort versions = mock(GraphVersionPort.class);
    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "sub", UUID.randomUUID(), TenantRole.MEMBER);
    private final UUID draftId = UUID.randomUUID();
    private final UUID projectId = UUID.randomUUID();
    private MockMvc mvc;

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(caller);
        when(versions.findById(any(), eq(draftId))).thenReturn(Optional.of(
                new GraphVersion(draftId, caller.tenantId(), projectId, 4, "DRAFT", Instant.now(), caller.userId(),
                        null, null)));
        when(modelService.promoteDraftVersion(any(), eq(projectId), eq(draftId), eq(caller.userId()))).thenReturn(
                new GraphVersion(draftId, caller.tenantId(), projectId, 4, "ACTIVE", Instant.now(), caller.userId(),
                        Instant.now(), null));
        mvc = MockMvcBuilders.standaloneSetup(new SourceGraphController(
                        mock(GraphStore.class), versions, mock(DatasetRepository.class),
                        mock(DataRepositoryRepository.class),
                        currentUser, modelService, projectAccess,
                        new com.fasterxml.jackson.databind.ObjectMapper(),
                        mock(edu.upc.dtak.aran.core.service.AuditService.class)))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    @Test
    @DisplayName("a draft of a project the caller cannot read is 404, names no project, and is not promoted")
    void aNonMemberCannotPromoteAProjectsDraft() throws Exception {
        when(projectAccess.requireEditable(caller, projectId))
                .thenThrow(new ResourceNotFoundException("project not found: " + projectId));

        mvc.perform(post("/api/graph/promote/{d}", draftId))
                .andExpect(status().isNotFound())
                .andExpect(jsonPath("$.detail", not(containsString(projectId.toString()))));
        verify(modelService, never()).promoteDraftVersion(any(), any(), any(), any());
    }

    @Test
    @DisplayName("a draft id that is not a version of this organisation is 404")
    void anUnknownDraftIs404() throws Exception {
        when(versions.findById(any(), eq(draftId))).thenReturn(Optional.empty());

        mvc.perform(post("/api/graph/promote/{d}", draftId))
                .andExpect(status().isNotFound());
        verify(modelService, never()).promoteDraftVersion(any(), any(), any(), any());
    }

    @Test
    @DisplayName("an editor of the version's project promotes its draft into that project")
    void aMemberPromotes() throws Exception {
        mvc.perform(post("/api/graph/promote/{d}", draftId))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.versionNumber").value(4));
        verify(projectAccess).requireEditable(caller, projectId);
        verify(modelService).promoteDraftVersion(any(), eq(projectId), eq(draftId), eq(caller.userId()));
    }
}
