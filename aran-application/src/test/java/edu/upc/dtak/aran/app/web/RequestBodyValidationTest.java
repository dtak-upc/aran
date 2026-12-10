package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockingDetails;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.patch;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.put;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import edu.upc.dtak.aran.app.web.OperatorInvocationController.InvocationRequest;
import java.lang.reflect.Constructor;
import java.util.Arrays;
import java.util.UUID;
import java.util.stream.Stream;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.Arguments;
import org.junit.jupiter.params.provider.MethodSource;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.request.MockHttpServletRequestBuilder;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;

/**
 * A request body that leaves out a required field is refused with a 400 that names the field,
 * before the controller runs — not the 500 a {@code NullPointerException} deeper in used to give.
 * Each controller is built over mocks it never reaches: a request that got past validation would
 * touch a mock and fail differently, so a 400 here is validation's alone.
 */
@DisplayName("Request bodies — a missing field is a 400 that names it")
class RequestBodyValidationTest {

    private static final String P = "/api/projects/" + UUID.randomUUID();
    private static final String ID = UUID.randomUUID().toString();

    private static MockMvc mvc;

    @BeforeAll
    static void setUp() throws Exception {
        mvc = MockMvcBuilders.standaloneSetup(
                        overMocks(IntegrationModelController.class),
                        overMocks(DataProductController.class),
                        overMocks(WorksheetController.class),
                        overMocks(QueryExportController.class),
                        overMocks(OperatorInvocationController.class),
                        overMocks(ApiTokenController.class),
                        overMocks(DataRepositoryController.class),
                        overMocks(TenantMemberController.class),
                        overMocks(CubeController.class))
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    static Stream<Arguments> refusedBodies() {
        return Stream.of(
                Arguments.of("model: add source", post(P + "/model/sources"), "{}", "datasetId"),
                Arguments.of("model: incremental add", post(P + "/model/incremental-integrate"), "{}", "datasetId"),
                Arguments.of("model: save wrapper", put(P + "/model/sources/" + ID + "/wrappers"),
                        "{\"sql\":\"SELECT 1\"}", "classIri"),
                Arguments.of("model: check wrapper", post(P + "/model/sources/" + ID + "/wrappers/check"),
                        "{\"sql\":\"SELECT 1\"}", "classIri"),
                Arguments.of("model: add alignment", post(P + "/model/mappings"),
                        "{\"kind\":\"class\",\"targetIri\":\"urn:b\"}", "sourceIri"),
                Arguments.of("model: add alignment without kind", post(P + "/model/mappings"),
                        "{\"sourceIri\":\"urn:a\",\"targetIri\":\"urn:b\"}", "kind"),
                Arguments.of("model: suggest", post(P + "/model/suggest"),
                        "{\"leftDatasetId\":\"" + ID + "\"}", "rightDatasetId"),
                Arguments.of("model: review decision", patch(P + "/model/mappings/" + ID),
                        "{\"label\":\"x\"}", "status"),
                Arguments.of("model: keep join suggestions", post(P + "/model/suggestions/joins"),
                        "{\"candidates\":[{\"iriA\":\"urn:a\",\"label\":\"x\"}]}", "candidates[0].iriB"),
                Arguments.of("model: add constraint", post(P + "/model/constraints"),
                        "{\"classIri\":\"urn:a\"}", "expression"),
                Arguments.of("model: enforce constraint", patch(P + "/model/constraints/" + ID), "{}", "enforced"),
                Arguments.of("model: discover constraints", post(P + "/model/constraints/discover"),
                        "{\"datasetId\":\"" + ID + "\"}", "classIri"),
                Arguments.of("products: create", post(P + "/products"), "{\"name\":\"p\"}", "oql"),
                Arguments.of("worksheets: create", post(P + "/worksheets"), "{\"title\":\"w\"}", "tabs"),
                Arguments.of("worksheets: save", put(P + "/worksheets/" + ID), "{\"tabs\":[]}", "title"),
                Arguments.of("query export", post("/api/query/export"), "{\"projectId\":\"" + ID + "\",\"format\":\"CSV\"}", "oql"),
                Arguments.of("query export without a project", post("/api/query/export"),
                        "{\"oql\":\"SELECT C.p FROM C\"}", "projectId"),
                Arguments.of("operators: invoke", post("/api/operators/query-engine/invoke"),
                        "{\"parameters\":{}}", "operation"),
                Arguments.of("operators: submit", post("/api/operators/query-engine/submit"),
                        "{\"parameters\":{}}", "operation"),
                Arguments.of("tokens: create", post("/api/tokens"), "{\"scope\":\"READ\"}", "name"),
                Arguments.of("worksheets: a null tab", post(P + "/worksheets"),
                        "{\"title\":\"w\",\"tabs\":[null]}", "tabs[0]"),
                Arguments.of("operators: invoke with a null parameter", post("/api/operators/query-engine/invoke"),
                        "{\"operation\":\"catalog\",\"parameters\":{\"x\":null}}", "parameters[x]"),
                Arguments.of("operators: submit with a null parameter", post("/api/operators/query-engine/submit"),
                        "{\"operation\":\"catalog\",\"parameters\":{\"x\":null}}", "parameters[x]"),
                Arguments.of("cubes: a null measure", post(P + "/cubes"),
                        "{\"name\":\"c\",\"definition\":{\"factClassIri\":\"urn:f\",\"measures\":[null],"
                                + "\"dimensions\":[]}}", "definition.measures[0]"),
                Arguments.of("cubes: a null dimension", post(P + "/cubes"),
                        "{\"name\":\"c\",\"definition\":{\"factClassIri\":\"urn:f\",\"measures\":[],"
                                + "\"dimensions\":[null]}}", "definition.dimensions[0]"));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("refusedBodies")
    @DisplayName("a body without a required field answers 400 naming it")
    void missingFieldIs400NamingIt(String what, MockHttpServletRequestBuilder request, String body,
                                   String field) throws Exception {
        mvc.perform(request.contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.title").value("Invalid request"))
                .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.startsWith(field + ": ")));
    }

    static Stream<Arguments> oversizedBodies() {
        return Stream.of(
                Arguments.of("products: a name over its 120-character column", post(P + "/products"),
                        "{\"name\":\"" + "p".repeat(121) + "\",\"oql\":\"SELECT * FROM A\"}",
                        "name: product name must be at most 120 characters"),
                Arguments.of("tokens: a name over its 120-character column", post("/api/tokens"),
                        "{\"name\":\"" + "t".repeat(121) + "\"}",
                        "name: token name must be at most 120 characters"),
                Arguments.of("model: an alignment label over its 200-character column", post(P + "/model/mappings"),
                        "{\"kind\":\"class\",\"sourceIri\":\"urn:a\",\"targetIri\":\"urn:b\",\"label\":\""
                                + "l".repeat(201) + "\"}",
                        "label: label must be at most 200 characters"),
                Arguments.of("model: a review label over its 200-character column", patch(P + "/model/mappings/" + ID),
                        "{\"status\":\"ACCEPTED\",\"label\":\"" + "l".repeat(201) + "\"}",
                        "label: label must be at most 200 characters"),
                // No email over 320 characters is well formed (64 before the @, 255 after), so the
                // email's bound is the format check's; only the display name needs its own.
                Arguments.of("members: a display name over its 256-character column", post("/api/tenant/members"),
                        "{\"email\":\"a@example.org\",\"displayName\":\"" + "d".repeat(257) + "\"}",
                        "displayName: size must be between 0 and 256"));
    }

    /**
     * Every text field of a repository request that is stored as written, with its column's
     * length. The secrets are left out: they are stored encrypted, so the column bounds the
     * ciphertext, not what the caller sends.
     */
    static Stream<Arguments> repositoryFields() {
        return Stream.of(
                Arguments.of("RELATIONAL_DB", "name", 255), Arguments.of("RELATIONAL_DB", "engine", 64),
                Arguments.of("RELATIONAL_DB", "host", 255), Arguments.of("RELATIONAL_DB", "database", 255),
                Arguments.of("RELATIONAL_DB", "username", 255), Arguments.of("RELATIONAL_DB", "schema", 255),
                Arguments.of("OBJECT_STORAGE", "provider", 64), Arguments.of("OBJECT_STORAGE", "endpoint", 1024),
                Arguments.of("OBJECT_STORAGE", "bucketName", 255), Arguments.of("OBJECT_STORAGE", "accessKey", 255),
                Arguments.of("OBJECT_STORAGE", "region", 64), Arguments.of("FILE_SYSTEM", "name", 255),
                Arguments.of("SINGER_TAP", "tapId", 64), Arguments.of("ICEBERG_REST", "catalogUri", 512),
                Arguments.of("ICEBERG_REST", "warehouse", 255), Arguments.of("ICEBERG_REST", "provider", 64),
                Arguments.of("ICEBERG_REST", "endpoint", 1024), Arguments.of("ICEBERG_REST", "accessKey", 255),
                Arguments.of("ICEBERG_REST", "region", 64));
    }

    @ParameterizedTest(name = "{0}.{1} ({2})")
    @MethodSource("repositoryFields")
    @DisplayName("a repository field one character over its column is a 400 naming it; at the column it passes validation")
    void repositoryFieldsAreBoundedByTheirColumns(String type, String field, int limit) throws Exception {
        mvc.perform(post(P + "/repositories").contentType(MediaType.APPLICATION_JSON)
                        .content(repositoryBody(type, field, "x".repeat(limit + 1))))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.startsWith(field + ": ")))
                .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString(
                        "at most " + limit + " characters")));
        mvc.perform(post(P + "/repositories").contentType(MediaType.APPLICATION_JSON)
                        .content(repositoryBody(type, field, "x".repeat(limit))))
                .andExpect(status().is(org.hamcrest.Matchers.not(400)));
    }

    /** A body of {@code type} valid in every field but {@code field}, which holds {@code value}. */
    private static String repositoryBody(String type, String field, String value) {
        java.util.Map<String, Object> body = new java.util.LinkedHashMap<>();
        body.put("type", type);
        body.put("name", "r");
        switch (type) {
            case "RELATIONAL_DB" -> {
                body.put("engine", "postgresql");
                body.put("host", "db");
                body.put("port", 5432);
                body.put("database", "d");
            }
            case "OBJECT_STORAGE" -> {
                body.put("provider", "S3");
                body.put("bucketName", "b");
            }
            case "SINGER_TAP" -> body.put("tapId", "t");
            case "ICEBERG_REST" -> body.put("catalogUri", "http://catalog");
            default -> { }
        }
        body.put(field, value);
        return body.entrySet().stream()
                .map(e -> "\"" + e.getKey() + "\":" + (e.getValue() instanceof Integer
                        ? e.getValue() : "\"" + e.getValue() + "\""))
                .collect(java.util.stream.Collectors.joining(",", "{", "}"));
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("oversizedBodies")
    @DisplayName("a name longer than its column answers 400 naming the limit, not a database error")
    void oversizedNameIs400(String what, MockHttpServletRequestBuilder request, String body,
                            String detail) throws Exception {
        mvc.perform(request.contentType(MediaType.APPLICATION_JSON).content(body))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(detail));
    }

    @Test
    @DisplayName("an operator invocation without a parameters map reads as an empty map")
    void invocationWithoutParametersIsAnEmptyMap() {
        assertThat(new InvocationRequest("list", null).parameters()).isEmpty();
    }

    private static Object overMocks(Class<?> controller) throws Exception {
        Constructor<?> ctor = Arrays.stream(controller.getConstructors())
                .max((a, b) -> Integer.compare(a.getParameterCount(), b.getParameterCount()))
                .orElseThrow();
        Object[] args = Arrays.stream(ctor.getParameterTypes()).map(RequestBodyValidationTest::mockOf).toArray();
        Object built = ctor.newInstance(args);
        assertThat(Arrays.stream(args).allMatch(a -> a == null || mockingDetails(a).isMock())).isTrue();
        return built;
    }

    private static Object mockOf(Class<?> type) {
        if (type.isPrimitive()) {
            return type == boolean.class ? Boolean.FALSE : type == long.class ? Long.valueOf(0) : Integer.valueOf(0);
        }
        return mock(type);
    }
}
