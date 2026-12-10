package edu.upc.dtak.aran.app.web;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.multipart;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.DataRepositoryService;
import edu.upc.dtak.aran.core.service.DatasetService;
import edu.upc.dtak.aran.core.service.SchemaDriftService;
import jakarta.validation.Validation;
import java.nio.charset.StandardCharsets;
import java.util.UUID;
import org.hamcrest.Matchers;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.http.MediaType;
import org.springframework.mock.web.MockMultipartFile;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * A dataset's name is held to its column (255 characters) on both registration routes, and the
 * upload route's {@code dataset} part — which arrives as text, out of {@code @Valid}'s reach — is
 * checked like the JSON route's body: a malformed, empty or nameless part is a 400 before
 * anything is stored, never a 500 from the database or a null name.
 */
@DisplayName("Dataset registration — the name fits its column and the upload's part is validated")
class DatasetRequestBoundsTest {

    private static final String LONG_NAME = "n".repeat(256);

    private final DatasetService datasetService = mock(DatasetService.class);
    private final CurrentUserResolver currentUser = mock(CurrentUserResolver.class);
    private MockMvc mvc;
    private final String base = "/api/projects/" + UUID.randomUUID() + "/repositories/" + UUID.randomUUID();

    @BeforeEach
    void setUp() {
        when(currentUser.require()).thenReturn(
                new AuthenticatedUser(UUID.randomUUID(), "sub", UUID.randomUUID(), TenantRole.MEMBER));
        mvc = MockMvcBuilders.standaloneSetup(new DatasetController(
                        datasetService, mock(DataRepositoryService.class), currentUser, new ObjectMapper(),
                        mock(DatasetResponses.class), mock(SchemaDriftService.class),
                        Validation.buildDefaultValidatorFactory().getValidator()))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    @Test
    @DisplayName("a 256-character name on the JSON route is a 400 naming the limit")
    void jsonRouteRefusesALongName() throws Exception {
        mvc.perform(post(base + "/datasets").contentType(MediaType.APPLICATION_JSON)
                        .content("{\"name\":\"" + LONG_NAME + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("name: dataset name must be at most 255 characters"));
        verifyNoInteractions(datasetService);
    }

    @Test
    @DisplayName("a 256-character name in the upload's part is a 400 naming the limit")
    void uploadRefusesALongName() throws Exception {
        mvc.perform(upload("{\"name\":\"" + LONG_NAME + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("name: dataset name must be at most 255 characters"));
        verifyNoInteractions(datasetService);
    }

    @Test
    @DisplayName("an upload whose part has no name is a 400 naming the field")
    void uploadRefusesANamelessPart() throws Exception {
        mvc.perform(upload("{\"description\":\"no name\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("name: dataset name is required"));
        verifyNoInteractions(datasetService);
    }

    @Test
    @DisplayName("an upload whose part is not JSON is a 400 that says which part and echoes none of it")
    void uploadRefusesAMalformedPart() throws Exception {
        mvc.perform(upload("{\"name\": SECRETTOKEN"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("The 'dataset' part could not be parsed as valid JSON."));
        verifyNoInteractions(datasetService);
    }

    @Test
    @DisplayName("an upload whose part has a field of the wrong type names the field, not the class Jackson reads it into")
    void uploadNamesAMistypedFieldOnly() throws Exception {
        mvc.perform(upload("{\"name\":{\"nested\":1}}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(
                        "The 'dataset' part's field 'name' has a value that does not match its expected type."));
        verifyNoInteractions(datasetService);
    }

    @Test
    @DisplayName("an upload whose part carries an unknown field is accepted, as the JSON route's body is")
    void uploadIgnoresAnUnknownField() throws Exception {
        when(datasetService.registerDatasetWithFile(any(), any(), any(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("reached the service"));
        mvc.perform(upload("{\"name\":\"rows\",\"bogus\":true}"))
                .andExpect(status().isInternalServerError());
    }

    @org.junit.jupiter.params.ParameterizedTest(name = "{0}")
    @org.junit.jupiter.params.provider.CsvSource({
            "/datasets/import, tableName",
            "/datasets/import-stream, stream",
            "/datasets/import-iceberg, tableIdentifier"})
    @DisplayName("an import whose source name is longer than the dataset name it becomes is a 400 naming the field; 255 passes")
    void importNamesAreBoundedByTheDatasetName(String route, String field) throws Exception {
        mvc.perform(post(base + route).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"" + field + "\":\"" + LONG_NAME + "\"}"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(field + ": " + field + " must be at most 255 characters"));
        verifyNoInteractions(datasetService);

        mvc.perform(post(base + route).contentType(MediaType.APPLICATION_JSON)
                        .content("{\"" + field + "\":\"" + "n".repeat(255) + "\"}"))
                .andExpect(status().is(Matchers.not(400)));
    }

    @Test
    @DisplayName("an upload whose part is JSON null is a 400, not a null dereference")
    void uploadRefusesANullPart() throws Exception {
        mvc.perform(upload("null"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("The 'dataset' part is empty: it needs at least a name."));
        verifyNoInteractions(datasetService);
    }

    @Test
    @DisplayName("a 255-character name in the upload's part is accepted")
    void uploadAcceptsANameAtTheLimit() throws Exception {
        when(datasetService.registerDatasetWithFile(any(), any(), any(), any(), any(), any(), any()))
                .thenThrow(new IllegalStateException("reached the service"));
        mvc.perform(upload("{\"name\":\"" + "n".repeat(255) + "\"}"))
                .andExpect(status().isInternalServerError());
    }

    private org.springframework.test.web.servlet.request.MockMultipartHttpServletRequestBuilder upload(String part) {
        return multipart(base + "/datasets")
                .file(new MockMultipartFile("dataset", "", MediaType.APPLICATION_JSON_VALUE,
                        part.getBytes(StandardCharsets.UTF_8)))
                .file(new MockMultipartFile("file", "rows.csv", "text/csv",
                        "a,b\n1,2\n".getBytes(StandardCharsets.UTF_8)));
    }
}
