package edu.upc.dtak.aran.app.config;

import edu.upc.dtak.aran.app.security.SecurityConfig;
import io.swagger.v3.oas.models.Components;
import io.swagger.v3.oas.models.OpenAPI;
import io.swagger.v3.oas.models.Operation;
import io.swagger.v3.oas.models.PathItem;
import io.swagger.v3.oas.models.headers.Header;
import io.swagger.v3.oas.models.info.Info;
import io.swagger.v3.oas.models.media.ComposedSchema;
import io.swagger.v3.oas.models.media.Content;
import io.swagger.v3.oas.models.media.IntegerSchema;
import io.swagger.v3.oas.models.media.MediaType;
import io.swagger.v3.oas.models.media.ObjectSchema;
import io.swagger.v3.oas.models.media.Schema;
import io.swagger.v3.oas.models.media.StringSchema;
import io.swagger.v3.oas.models.responses.ApiResponse;
import io.swagger.v3.oas.models.responses.ApiResponses;
import io.swagger.v3.oas.models.security.SecurityRequirement;
import io.swagger.v3.oas.models.security.SecurityScheme;
import io.swagger.v3.oas.models.servers.Server;
import org.jspecify.annotations.Nullable;
import org.springdoc.core.customizers.OpenApiCustomizer;
import org.springdoc.core.customizers.OperationCustomizer;
import org.springframework.beans.factory.ObjectProvider;
import org.springframework.boot.info.BuildProperties;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.MethodParameter;
import org.springframework.core.annotation.AnnotatedElementUtils;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RequestPart;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.ValueConstants;
import org.springframework.web.method.HandlerMethod;
import org.springframework.web.multipart.MultipartFile;

import java.lang.reflect.ParameterizedType;
import java.lang.reflect.RecordComponent;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;

@Configuration
public class OpenApiConfig {

    static final String BEARER = "bearer";
    static final String PROBLEM = "Problem";
    static final String ICEBERG_ERROR = "IcebergError";

    /**
     * The statuses a route answers whether or not its handler runs, and what each means. Anything
     * else an operation lists is read from its handler or declared on it with
     * {@code @ApiResponse}.
     */
    /**
     * The reads that answer "none" as a 404 with an empty body (their handlers build
     * {@code ResponseEntity.notFound()}). Their 404 declares no body: a client generated to parse
     * the problem body would fail on their most common answer. Springdoc cannot carry an empty
     * content from the annotation (an empty {@code @Content} drops the 200's schema instead).
     */
    private static final Set<String> EMPTY_NOT_FOUND = Set.of("getRefreshPolicy", "getPendingDatasetVersion");

    private static final Map<String, String> STANDARD_ERRORS = Map.ofEntries(
            Map.entry("400", "The request is malformed or names something invalid; the detail says what."),
            Map.entry("401", "No valid credential: none was sent, or it is unknown, expired or revoked "
                    + "(an empty body and a WWW-Authenticate challenge), or it is of a kind this "
                    + "deployment does not accept (a problem body naming the kinds it does)."),
            Map.entry("402", "The organization's license does not allow this: none is on file "
                    + "(LICENSE_REQUIRED), it has expired or is suspended (LICENSE_EXPIRED), or a "
                    + "limit is reached (LICENSE_LIMIT_EXCEEDED, with limit, currentUsage and maxAllowed)."),
            Map.entry("403", "Signed in but not allowed: the caller lacks the role the action needs "
                    + "(PROJECT_ROLE_REQUIRED names it), belongs to no organization, uses an API token "
                    + "that is read-only or barred from administration, or sent a credential without "
                    + "TLS where the deployment requires it."),
            Map.entry("404", "Nothing the caller can read is at this address. Something the caller "
                    + "may not see answers the same 404 as something that does not exist."),
            Map.entry("409", "The request is well formed, but the current state refuses it; "
                    + "errorCode says why."),
            Map.entry("422", "The query or operation ran and failed; errorCode, detail and data say why."),
            Map.entry("429", "Too many requests from this address or user. Retry after the "
                    + "Retry-After interval."),
            Map.entry("500", "An unexpected failure. The body never carries its cause; the server's "
                    + "log does."),
            Map.entry("502", "The source refused or failed the read; the detail carries its message."),
            Map.entry("503", "A service Aran depends on is unavailable; component names it (DATABASE, "
                    + "GRAPH_STORE, LAKE or IDENTITY_PROVIDER). Retry later."));

    /**
     * Title, version and the one way to authenticate. The version is the build's, so the published
     * snapshot moves with a release instead of keeping a number someone forgot to edit.
     */
    @Bean
    public OpenAPI aranOpenApi(ObjectProvider<BuildProperties> build) {
        BuildProperties properties = build.getIfAvailable();
        return new OpenAPI()
                .info(new Info()
                        .title("Aran REST API")
                        .version(properties != null ? properties.getVersion() : "unknown")
                        .description("The HTTP API of an Aran deployment, the one its web client uses. "
                                + "Paths are relative to the deployment's own address. An error answers a "
                                + "problem body (RFC 9457) whose detail is a sentence for a person. An error "
                                + "that has a code of its own carries it as errorCode, which is stable; a "
                                + "plain malformed request, refusal of access or missing resource carries "
                                + "none, so branch on the status there. The Iceberg catalog's routes answer "
                                + "the Iceberg REST error body instead."))
                .components(new Components()
                        .addSecuritySchemes(BEARER, new SecurityScheme()
                                .type(SecurityScheme.Type.HTTP)
                                .scheme("bearer")
                                .description("Send `Authorization: Bearer <token>`. Two kinds of token are "
                                        + "accepted: an access token from the deployment's sign-in service "
                                        + "(Keycloak, realm aran), which is what the web client sends, and a "
                                        + "personal API token (it starts aran_pat_; create one with POST "
                                        + "/api/tokens). An API token never reaches the administration routes, "
                                        + "and a READ token only reads. A JDBC client may send an API token as "
                                        + "the password of HTTP Basic on /api/jdbc, and the job event stream "
                                        + "also takes the token as its access_token query parameter, because a "
                                        + "browser's EventSource cannot send a header. GET /api/auth/policy "
                                        + "says which of these the deployment accepts.")))
                // Without a server of its own, springdoc names the host of whatever request
                // generated the document, which is no reader's deployment.
                .servers(List.of(new Server().url("/")
                        .description("The Aran deployment's own address; every path is relative to it.")))
                .addSecurityItem(new SecurityRequirement().addList(BEARER));
    }

    /** The body {@code ApiExceptionHandler} and the security filters write for an error. */
    private static Schema<?> problemSchema() {
        return new ObjectSchema()
                .description("An error. title and status are always there; errorCode and the members after "
                        + "it appear only with the errors that set them.")
                .addProperty("type", new StringSchema()
                        .description("about:blank where it is sent (a refused sign-in or token, a request "
                                + "limit); most errors leave it out."))
                .addProperty("title", new StringSchema().description("A short summary, such as Conflict."))
                .addProperty("status", new IntegerSchema().description("The HTTP status."))
                .addProperty("detail", new StringSchema().description("What happened and what to do, for a person."))
                .addProperty("instance", new StringSchema().description("The request's path."))
                .addProperty("errorCode", new StringSchema()
                        .description("A stable code to branch on, such as NAME_TAKEN or PROJECT_ROLE_REQUIRED."))
                .addProperty("data", new ObjectSchema()
                        .description("A failed query's structured detail (422)."))
                .addProperty("jobId", new StringSchema().format("uuid")
                        .description("The compile already running (COMPILE_ALREADY_RUNNING)."))
                .addProperty("component", new StringSchema()
                        .description("The service that is down (503): DATABASE, GRAPH_STORE, LAKE or IDENTITY_PROVIDER."))
                .addProperty("licenseStatus", new StringSchema()
                        .description("Why the license stopped this (LICENSE_EXPIRED)."))
                .addProperty("expiresAt", new StringSchema().format("date-time")
                        .description("When the license expired (LICENSE_EXPIRED)."))
                .addProperty("limit", new StringSchema()
                        .description("The license limit reached (LICENSE_LIMIT_EXCEEDED), such as maxProjects."))
                .addProperty("currentUsage", new IntegerSchema().format("int64"))
                .addProperty("maxAllowed", new IntegerSchema().format("int64"))
                // Not "type": Spring's ProblemDetail has none unless one is set, and the handler sets
                // none, so a body from ApiExceptionHandler carries no type member at all.
                .required(List.of("title", "status"));
    }

    /** The Iceberg REST specification's error body, which an Iceberg client reads. */
    private static Schema<?> icebergErrorSchema() {
        return new ObjectSchema()
                .description("The Iceberg REST error body. Aran's own errorCode and the problem body's "
                        + "other members ride beside message, type and code.")
                .addProperty("error", new ObjectSchema()
                        .addProperty("message", new StringSchema())
                        .addProperty("type", new StringSchema().description("Such as NotFoundException."))
                        .addProperty("code", new IntegerSchema())
                        .addProperty("errorCode", new StringSchema())
                        .required(List.of("message", "type", "code")))
                .required(List.of("error"));
    }

    /**
     * What a handler proves it answers. A {@code ResponseEntity<Void>} answers 204; a body, a
     * required or typed query parameter, a part or a required header can be refused as malformed
     * (400); a path variable of a type other than String that does not convert answers 404, the
     * status every missing thing answers.
     *
     * <p>Statuses only the handler's body knows are declared on it with {@code @ApiResponse}, and
     * springdoc treats a declaration in three ways this undoes: it gives a declared error the
     * handler's success body and, without a description, the status's reason phrase; and when
     * nothing declared is a 2xx it drops the success it would otherwise list. So a declared error
     * keeps only a body and a description it declares itself (the shared ones are attached
     * later), and the success comes back under the handler's status with the body springdoc
     * derived from its return type.
     */
    @Bean
    public OperationCustomizer statusesFromHandlers() {
        return (operation, handler) -> {
            ApiResponses responses = operation.getResponses();
            if (responses == null) {
                return operation;
            }
            Content successBody = null;
            for (var declared : AnnotatedElementUtils.findMergedRepeatableAnnotations(
                    handler.getMethod(), io.swagger.v3.oas.annotations.responses.ApiResponse.class)) {
                ApiResponse response = responses.get(declared.responseCode());
                if (response == null || declared.responseCode().startsWith("2")) {
                    continue;
                }
                if (declared.description().isBlank()) {
                    // springdoc's reason phrase; the shared description replaces it.
                    response.setDescription(null);
                }
                if (declared.content().length == 0) {
                    if (successBody == null) {
                        successBody = response.getContent();
                    }
                    response.setContent(null);
                }
            }
            if (returnsNoContent(handler)) {
                responses.remove("200");
                responses.computeIfAbsent("204", code -> new ApiResponse().description("No content."));
            } else if (responses.keySet().stream().noneMatch(code -> code.startsWith("2"))) {
                HttpStatus status = successStatus(handler);
                responses.addApiResponse(String.valueOf(status.value()),
                        new ApiResponse().description(status.getReasonPhrase()).content(successBody));
            }
            if (canBeMalformed(handler)) {
                responses.computeIfAbsent("400", code -> new ApiResponse());
            }
            for (MethodParameter parameter : handler.getMethodParameters()) {
                if (parameter.hasParameterAnnotation(PathVariable.class)
                        && parameter.getParameterType() != String.class) {
                    responses.computeIfAbsent("404", code -> new ApiResponse());
                }
            }
            return operation;
        };
    }

    private static HttpStatus successStatus(HandlerMethod handler) {
        ResponseStatus status = handler.getMethodAnnotation(ResponseStatus.class);
        return status != null ? status.code() : HttpStatus.OK;
    }

    private static boolean returnsNoContent(HandlerMethod handler) {
        var type = handler.getReturnType().getGenericParameterType();
        return type instanceof ParameterizedType p && p.getRawType() == ResponseEntity.class
                && p.getActualTypeArguments()[0] == Void.class;
    }

    private static boolean canBeMalformed(HandlerMethod handler) {
        for (MethodParameter parameter : handler.getMethodParameters()) {
            RequestBody body = parameter.getParameterAnnotation(RequestBody.class);
            if (body != null && (body.required() || parameter.getParameterType() != String.class)) {
                return true;
            }
            if (parameter.hasParameterAnnotation(RequestPart.class)
                    || parameter.getParameterType() == MultipartFile.class) {
                return true;
            }
            RequestParam param = parameter.getParameterAnnotation(RequestParam.class);
            if (param != null && ((param.required() && ValueConstants.DEFAULT_NONE.equals(param.defaultValue()))
                    || !isText(parameter))) {
                return true;
            }
            RequestHeader header = parameter.getParameterAnnotation(RequestHeader.class);
            if (header != null && header.required() && ValueConstants.DEFAULT_NONE.equals(header.defaultValue())) {
                return true;
            }
        }
        return false;
    }

    /** A String, or a list of them: a value that converts whatever the caller sends. */
    private static boolean isText(MethodParameter parameter) {
        Class<?> type = parameter.getParameterType();
        if (type == String.class) {
            return true;
        }
        return List.class.isAssignableFrom(type)
                && parameter.getGenericParameterType() instanceof ParameterizedType p
                && p.getActualTypeArguments()[0] == String.class;
    }

    /**
     * What the security chain and the exception handler add to every route: on all but the
     * anonymous routes the bearer scheme with 401, 403 and 503 (the caller's membership is read
     * from the database before any handler runs); 429 and 500 everywhere. Then every error gets
     * its body — the Iceberg error body on the Iceberg routes, where the exception handler's
     * answer is rewritten, except 401 and 429, which security filters write before that — and a
     * description where its declaration gave none.
     */
    @Bean
    public OpenApiCustomizer securityAndErrorBodies() {
        return openApi -> {
            // Here rather than on the definition: springdoc replaces its schemas with the ones it
            // derives from the handlers.
            openApi.getComponents()
                    .addSchemas(PROBLEM, problemSchema())
                    .addSchemas(ICEBERG_ERROR, icebergErrorSchema());
            if (openApi.getPaths() == null) {
                return;
            }
            openApi.getPaths().forEach((path, item) -> item.readOperationsMap().forEach((method, operation) -> {
                boolean anonymous = method == PathItem.HttpMethod.GET
                        && SecurityConfig.ANONYMOUS_API_GETS.contains(path);
                ApiResponses responses = operation.getResponses();
                if (anonymous) {
                    operation.setSecurity(List.of());
                } else {
                    for (String code : List.of("401", "403", "503")) {
                        responses.computeIfAbsent(code, c -> new ApiResponse());
                    }
                }
                responses.computeIfAbsent("429", c -> new ApiResponse()
                        .addHeaderObject("Retry-After", new Header()
                                .description("Seconds to wait.").schema(new IntegerSchema())));
                responses.computeIfAbsent("500", c -> new ApiResponse());
                boolean iceberg = path.startsWith("/api/iceberg/");
                // A HEAD answer has no body to describe.
                boolean head = method == PathItem.HttpMethod.HEAD;
                boolean emptyNotFound = EMPTY_NOT_FOUND.contains(operation.getOperationId());
                responses.forEach((code, response) -> describeError(code, response, iceberg,
                        head || emptyNotFound && code.equals("404")));
                sort(operation);
            }));
        };
    }

    private static void describeError(String code, ApiResponse response, boolean iceberg, boolean noBody) {
        if (code.startsWith("2")) {
            return;
        }
        if (response.getDescription() == null || response.getDescription().isBlank()) {
            response.setDescription(STANDARD_ERRORS.getOrDefault(code, "An error."));
        }
        if (noBody || (response.getContent() != null && !response.getContent().isEmpty())) {
            return;
        }
        Schema<?> body;
        if (!iceberg || code.equals("401") || code.equals("429")) {
            body = ref(PROBLEM);
        } else if (code.equals("403")) {
            // A TLS refusal is a filter's problem body; a refusal by the handler is Iceberg's.
            body = new ComposedSchema().oneOf(List.of(ref(ICEBERG_ERROR), ref(PROBLEM)));
        } else {
            body = ref(ICEBERG_ERROR);
        }
        String mediaType = iceberg && !code.equals("401") && !code.equals("429")
                ? org.springframework.http.MediaType.APPLICATION_JSON_VALUE
                : org.springframework.http.MediaType.APPLICATION_PROBLEM_JSON_VALUE;
        response.setContent(new Content().addMediaType(mediaType, new MediaType().schema(body)));
    }

    private static Schema<?> ref(String name) {
        return new Schema<>().$ref("#/components/schemas/" + name);
    }

    private static void sort(Operation operation) {
        ApiResponses sorted = new ApiResponses();
        new TreeMap<>(operation.getResponses()).forEach(sorted::addApiResponse);
        operation.setResponses(sorted);
    }

    @Bean
    public OpenApiCustomizer requireNonNullableRecordFields() {
        return openApi -> {
            if (openApi.getComponents() == null || openApi.getComponents().getSchemas() == null) return;

            java.util.List<Class<?>> wrappers = java.util.List.of(
                edu.upc.dtak.aran.app.web.dto.AdminDtos.class,
                edu.upc.dtak.aran.app.web.dto.DashboardDtos.class,
                edu.upc.dtak.aran.app.web.dto.DataRepositoryDtos.class,
                edu.upc.dtak.aran.app.web.dto.DatasetDtos.class,
                edu.upc.dtak.aran.app.web.dto.GraphDtos.class,
                edu.upc.dtak.aran.app.web.dto.JobDtos.class,
                edu.upc.dtak.aran.app.web.dto.ModelDtos.class,
                edu.upc.dtak.aran.app.web.dto.ProductDtos.class,
                edu.upc.dtak.aran.app.web.dto.ProjectDtos.class,
                edu.upc.dtak.aran.app.web.dto.SchemaVersionDtos.class
            );

            java.util.Map<String, Class<?>> schemaToClass = new java.util.HashMap<>();
            for (Class<?> w : wrappers) {
                if (w.isRecord()) schemaToClass.put(w.getSimpleName(), w);
                for (Class<?> inner : w.getDeclaredClasses()) {
                    if (inner.isRecord()) schemaToClass.put(inner.getSimpleName(), inner);
                }
            }

            openApi.getComponents().getSchemas().forEach((schemaName, schema) -> {
                Class<?> clazz = schemaToClass.get(schemaName);
                if (clazz != null) {
                    for (RecordComponent rc : clazz.getRecordComponents()) {
                        if (!rc.isAnnotationPresent(Nullable.class)) {
                            schema.addRequiredItem(rc.getName());
                        }
                    }
                }
            });
        };
    }

    @Bean
    public OpenApiCustomizer defaultProducesJson() {
        return openApi -> {
            if (openApi.getPaths() != null) {
                openApi.getPaths().values().forEach(pathItem -> {
                    pathItem.readOperations().forEach(operation -> {
                        if (operation.getResponses() != null) {
                            operation.getResponses().values().forEach(response -> {
                                if (response.getContent() != null && response.getContent().containsKey("*/*")) {
                                    var content = response.getContent().remove("*/*");
                                    response.getContent().put(org.springframework.http.MediaType.APPLICATION_JSON_VALUE, content);
                                }
                            });
                        }
                    });
                });
            }
        };
    }
}
