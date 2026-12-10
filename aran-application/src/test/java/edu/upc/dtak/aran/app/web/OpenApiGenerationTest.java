package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.BaseIntegrationTest;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import io.swagger.v3.oas.annotations.Operation;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.beans.factory.annotation.Qualifier;
import org.springframework.boot.info.BuildProperties;
import org.springframework.http.ResponseEntity;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping;
import tools.jackson.databind.JsonNode;
import tools.jackson.databind.ObjectMapper;

import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardOpenOption;
import java.lang.reflect.ParameterizedType;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import static org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.user;

class OpenApiGenerationTest extends BaseIntegrationTest {

    @Autowired
    private MockMvc mockMvc;

    @Autowired
    @Qualifier("requestMappingHandlerMapping")
    private RequestMappingHandlerMapping handlerMappings;

    @Autowired
    private BuildProperties build;

    /** The routes the API security chain lets through unauthenticated, each a GET. */
    private static final Set<String> ANONYMOUS = Set.of("GET /api/auth/policy", "GET /api/health");

    private JsonNode apiDocs() throws Exception {
        return new ObjectMapper().readTree(mockMvc.perform(get("/v3/api-docs").with(user("probe")))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString());
    }

    /** Every operation of the document by its "METHOD /path". */
    private static Map<String, JsonNode> operations(JsonNode docs) {
        Map<String, JsonNode> operations = new HashMap<>();
        for (var path : docs.path("paths").properties()) {
            for (var method : path.getValue().properties()) {
                if (method.getValue().isObject()) {
                    operations.put(method.getKey().toUpperCase() + " " + path.getKey(), method.getValue());
                }
            }
        }
        return operations;
    }

    private static Map<String, JsonNode> byOperationId(JsonNode docs) {
        Map<String, JsonNode> byId = new HashMap<>();
        operations(docs).values().forEach(op -> byId.put(op.path("operationId").asString(""), op));
        return byId;
    }

    private static Set<String> statuses(JsonNode op) {
        Set<String> codes = new TreeSet<>();
        op.path("responses").propertyNames().forEach(codes::add);
        return codes;
    }

    @Test
    void generateOpenApiDocs() throws Exception {
        String apiDocs = mockMvc.perform(get("/v3/api-docs").with(user("probe")))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        Path outputPath = Paths.get("build", "openapi.json");
        Files.createDirectories(outputPath.getParent());
        Files.writeString(outputPath, apiDocs, StandardOpenOption.CREATE, StandardOpenOption.TRUNCATE_EXISTING);
    }

    /**
     * The published REST reference is read by people. A generated id such as {@code list_6} says
     * nothing, and a tag such as {@code data-product-controller} leaks a class name; both appear
     * the moment a controller is added without an explicit operation id and tag.
     */
    @Test
    @DisplayName("every operation has a readable unique id and no tag is a class name")
    void operationIdsAndTagsAreReadable() throws Exception {
        String apiDocs = mockMvc.perform(get("/v3/api-docs").with(user("probe")))
                .andExpect(status().isOk())
                .andReturn()
                .getResponse()
                .getContentAsString();

        List<String> problems = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        int operations = 0;
        for (var path : new ObjectMapper().readTree(apiDocs).path("paths").properties()) {
            for (var method : path.getValue().properties()) {
                JsonNode op = method.getValue();
                if (!op.isObject()) continue;
                operations++;
                String where = method.getKey().toUpperCase() + " " + path.getKey();
                String id = op.path("operationId").asString("");
                if (id.isEmpty()) problems.add(where + " has no operationId");
                else if (id.matches(".*_\\d+$")) problems.add(where + " has a generated operationId " + id);
                else if (!id.matches("[a-z][A-Za-z0-9]*")) problems.add(where + " operationId is not lowerCamelCase: " + id);
                else if (!seen.add(id)) problems.add(where + " repeats operationId " + id);
                for (JsonNode tag : op.path("tags")) {
                    String name = tag.asString("");
                    if (name.endsWith("-controller") || name.endsWith("-endpoints")) {
                        problems.add(where + " has the class-name tag " + name);
                    }
                }
            }
        }
        assertThat(operations).as("operations in the document").isGreaterThan(100);
        assertThat(problems).isEmpty();
    }

    @Test
    @DisplayName("the document names the product and the build's version, and no generated server")
    void infoIsAransNotTheGeneratorsDefault() throws Exception {
        JsonNode docs = apiDocs();

        assertThat(docs.path("info").path("title").asString("")).isEqualTo("Aran REST API");
        assertThat(docs.path("info").path("version").asString("")).isEqualTo(build.getVersion());
        assertThat(docs.path("info").path("description").asString("")).isNotBlank();
        for (JsonNode server : docs.path("servers")) {
            assertThat(server.path("url").asString(""))
                    .as("a server springdoc names after the host of the request that generated the document")
                    .isEqualTo("/");
        }
    }

    @Test
    @DisplayName("every operation but the anonymous ones requires the bearer scheme")
    void bearerSchemeIsDeclaredAndApplied() throws Exception {
        JsonNode docs = apiDocs();

        JsonNode scheme = docs.path("components").path("securitySchemes").path("bearer");
        assertThat(scheme.path("type").asString("")).isEqualTo("http");
        assertThat(scheme.path("scheme").asString("")).isEqualTo("bearer");
        assertThat(scheme.path("description").asString("")).contains("aran_pat_");
        assertThat(docs.path("security").toString()).isEqualTo("[{\"bearer\":[]}]");

        List<String> problems = new ArrayList<>();
        operations(docs).forEach((where, op) -> {
            boolean anonymous = op.has("security") && op.path("security").isEmpty();
            if (anonymous != ANONYMOUS.contains(where)) {
                problems.add(where + (anonymous ? " is documented as anonymous" : " is documented as needing sign-in"));
            }
            Set<String> codes = statuses(op);
            if (!anonymous && !(codes.contains("401") && codes.contains("403"))) {
                problems.add(where + " needs sign-in but lists no 401 and 403: " + codes);
            }
        });
        assertThat(problems).isEmpty();
    }

    /**
     * The schema once required a "type" member, and the handler sends none: Spring's ProblemDetail
     * has no type unless one is set. A client generated from the description would have refused
     * every plain 404 as malformed. What the schema requires must be in a body the handler writes.
     */
    @Test
    @DisplayName("a body the error handler writes carries every member the Problem schema requires")
    void aHandlerBodyCarriesWhatTheSchemaRequires() throws Exception {
        JsonNode required = apiDocs().path("components").path("schemas").path("Problem").path("required");
        JsonNode body = new ObjectMapper().readTree(mockMvc.perform(get("/api/no-such-route").with(user("probe")))
                .andExpect(status().isNotFound())
                .andReturn()
                .getResponse()
                .getContentAsString());

        assertThat(required.size()).as("the schema requires something").isPositive();
        for (int i = 0; i < required.size(); i++) {
            String member = required.get(i).asString("");
            assertThat(body.has(member)).as("the 404 body %s has the required member '%s'", body, member).isTrue();
        }
    }

    /**
     * A reader of the reference learns from it what can go wrong. An operation that lists only its
     * success says nothing can, which is never true here: every route is behind the rate limit, and
     * every failure the handler did not foresee answers the problem body with a 500.
     */
    @Test
    @DisplayName("every operation lists an error status, each with a described body")
    void everyOperationListsItsErrors() throws Exception {
        JsonNode docs = apiDocs();

        assertThat(docs.path("components").path("schemas").path("Problem").path("properties").propertyNames())
                .contains("type", "title", "status", "detail", "errorCode");
        List<String> problems = new ArrayList<>();
        operations(docs).forEach((where, op) -> {
            boolean anyError = false;
            for (var response : op.path("responses").properties()) {
                if (response.getKey().startsWith("2")) continue;
                anyError = true;
                if (response.getValue().path("description").asString("").isBlank()) {
                    problems.add(where + " " + response.getKey() + " has no description");
                }
            }
            if (!anyError) problems.add(where + " lists no error status");
        });
        assertThat(problems).isEmpty();
    }

    /**
     * Read from the handlers themselves: a handler declared to return {@code ResponseEntity<Void>}
     * answers 204 (or an error), so documenting a 200 tells a client to expect a body that never
     * comes.
     */
    @Test
    @DisplayName("an operation whose handler returns no content lists 204 and never 200")
    void noContentHandlersListNo200() throws Exception {
        Map<String, JsonNode> byId = byOperationId(apiDocs());

        List<String> problems = new ArrayList<>();
        int checked = 0;
        for (HandlerMethod handler : handlerMappings.getHandlerMethods().values()) {
            Operation annotation = handler.getMethodAnnotation(Operation.class);
            JsonNode op = annotation == null ? null : byId.get(annotation.operationId());
            if (op == null || !returnsNoContent(handler)) continue;
            checked++;
            Set<String> codes = statuses(op);
            if (codes.contains("200") || !codes.contains("204")) {
                problems.add(annotation.operationId() + " returns no content but lists " + codes);
            }
        }
        assertThat(checked).as("handlers returning no content").isGreaterThan(10);
        assertThat(problems).isEmpty();
    }

    private static boolean returnsNoContent(HandlerMethod handler) {
        var type = handler.getReturnType().getGenericParameterType();
        return type instanceof ParameterizedType p && p.getRawType() == ResponseEntity.class
                && p.getActualTypeArguments()[0] == Void.class;
    }

    @Test
    @DisplayName("a job start answers 202 and a create 201, without a 200 beside them")
    void jobStartsAndCreatesListTheirOwnSuccess() throws Exception {
        Map<String, JsonNode> byId = byOperationId(apiDocs());

        for (String jobStart : List.of("compileModel", "incrementalIntegrate", "discoverConstraints",
                "materializeProduct", "refreshDataset", "uploadDatasetVersion",
                "applyPendingDatasetVersion", "submitOperator")) {
            assertThat(statuses(byId.get(jobStart))).as(jobStart).contains("202").doesNotContain("200");
        }
        for (String create : List.of("createProject", "addProjectMember", "createRepository",
                "registerDataset", "importDatasetFromTable", "createWorksheet", "createTenantMember",
                "createProduct", "createApiToken")) {
            assertThat(statuses(byId.get(create))).as(create).contains("201").doesNotContain("200");
        }
    }

    @Test
    @DisplayName("the worksheet save requires If-Match and lists 428 and 409")
    void worksheetSaveIsConditional() throws Exception {
        JsonNode save = byOperationId(apiDocs()).get("saveWorksheet");

        JsonNode ifMatch = null;
        for (JsonNode parameter : save.path("parameters")) {
            if ("If-Match".equals(parameter.path("name").asString(""))) ifMatch = parameter;
        }
        assertThat(ifMatch).isNotNull();
        assertThat(ifMatch.path("required").asBoolean(false)).isTrue();
        assertThat(statuses(save)).contains("200", "409", "428");
    }

    /*
     * These reads answer "none" as a 404 with an empty body, so declaring the problem body would
     * make a generated client fail to parse their most common answer.
     */
    @Test
    @DisplayName("a 404 that can be an empty body declares no body")
    void emptyNotFoundDeclaresNoBody() throws Exception {
        Map<String, JsonNode> byId = byOperationId(apiDocs());

        for (String read : List.of("getRefreshPolicy", "getPendingDatasetVersion")) {
            JsonNode notFound = byId.get(read).path("responses").path("404");
            assertThat(notFound.isObject()).as(read).isTrue();
            assertThat(notFound.path("content").propertyNames()).as(read).isEmpty();
        }
    }

    /*
     * 429 and 500 are added to every operation, so "lists an error" alone cannot fail. An operation
     * that takes a body or a path value can be refused for it (400 for a malformed body, 404 for an
     * address naming nothing), which is the part derived per operation and the part that can be lost.
     */
    @Test
    @DisplayName("an operation with a body or a path value lists a refusal of its own")
    void operationsWithInputListTheirOwnRefusal() throws Exception {
        List<String> problems = new ArrayList<>();
        int checked = 0;
        for (var entry : operations(apiDocs()).entrySet()) {
            JsonNode op = entry.getValue();
            boolean pathValue = false;
            for (JsonNode parameter : op.path("parameters")) {
                pathValue |= "path".equals(parameter.path("in").asString(""));
            }
            if (!pathValue && !op.has("requestBody")) continue;
            checked++;
            boolean own = statuses(op).stream().anyMatch(code -> code.startsWith("4")
                    && !List.of("401", "403", "429").contains(code));
            if (!own) problems.add(entry.getKey() + " lists " + statuses(op));
        }
        assertThat(checked).as("operations with a body or a path value").isGreaterThan(50);
        assertThat(problems).isEmpty();
    }

    @Test
    @DisplayName("a sample of operations lists exactly the statuses its handler can answer")
    void sampleOperationsListTheirStatuses() throws Exception {
        Map<String, JsonNode> byId = byOperationId(apiDocs());
        Map<String, Set<String>> expected = Map.of(
                "saveWorksheet", Set.of("200", "400", "401", "403", "404", "409", "428", "429", "500", "503"),
                "compileModel", Set.of("202", "401", "403", "404", "409", "429", "500", "503"),
                "createProject", Set.of("201", "400", "401", "402", "403", "429", "500", "503"),
                "deleteRepository", Set.of("204", "401", "403", "404", "429", "500", "503"),
                "getHealth", Set.of("200", "429", "500"));

        expected.forEach((id, codes) -> assertThat(statuses(byId.get(id))).as(id).isEqualTo(new TreeSet<>(codes)));
    }
}
