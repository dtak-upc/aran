package edu.upc.dtak.aran.adapter.persistence;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.fasterxml.jackson.databind.node.TextNode;
import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.io.IOException;
import java.io.InputStream;
import java.lang.reflect.Method;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.URLDecoder;
import java.net.http.HttpClient;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.slf4j.MDC;

/**
 * The Java half of the lake's HTTP contract. {@code tests/sidecar_contract/lake_http_contract.json}
 * lists every lake route this client calls, beside the health probe's; aran-lake's own suite
 * sends the same samples to the real lake. Here the real client, with its real HTTP stack, talks to a stub that refuses any
 * request the file does not describe and answers with only the fields the file lists, so a client
 * that starts reading a field the lake was never held to send fails here as well.
 */
@DisplayName("HttpLakeClient speaks the lake's HTTP contract")
class LakeHttpContractTest {

    private static final UUID TENANT = UUID.fromString("1f2e3d4c-5b6a-4978-8a9b-0c1d2e3f4a5b");
    private static final UUID ACTOR = UUID.fromString("6a5b4c3d-2e1f-4a0b-9c8d-7e6f5a4b3c2d");
    private static final String OBJECT_STORE = "/object-store/";

    private final ObjectMapper json = new ObjectMapper();
    private final List<String> problems = Collections.synchronizedList(new ArrayList<>());
    private final Set<String> answered = Collections.synchronizedSet(new LinkedHashSet<>());
    private final Map<String, JsonNode> routes = new LinkedHashMap<>();
    private volatile byte[] stored = new byte[0];
    private HttpServer server;
    private String base;
    private HttpLakeClient client;

    @TempDir
    Path dir;

    /** One client call per contract entry, and the LakeClient methods it exercises. */
    private record Call(List<String> clientMethods, Step step) {}

    @FunctionalInterface
    private interface Step {
        void run(JsonNode sample) throws Exception;
    }

    @BeforeEach
    void start() throws IOException {
        for (JsonNode route : contract().get("routes")) {
            // An entry with a caller is another class's lake call (the health probe), held by that class's test.
            if (!route.has("caller")) {
                routes.put(route.get("name").asText(), route);
            }
        }
        server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", this::handle);
        server.start();
        base = "http://127.0.0.1:" + server.getAddress().getPort();
        client = new HttpLakeClient(base, "contract-secret", json, HttpClient.newBuilder()
                .version(HttpClient.Version.HTTP_1_1).build());
    }

    @AfterEach
    void stop() {
        server.stop(0);
        MDC.clear();
    }

    @Test
    @DisplayName("every lake call the client makes is a contract entry, sent as the entry says, and parses the entry's answer")
    void everyCallMatchesTheContract() throws Exception {
        Map<String, Call> calls = new LinkedHashMap<>();
        calls.put("init_upload", new Call(List.of("initUpload"), sample -> {
            LakeClient.InitUploadResponse init = client.initUpload(TENANT,
                    UUID.fromString(text(sample, "path", "dataset_id")),
                    sample.get("request").get("declared_size_bytes").asLong(),
                    text(sample, "request", "content_type"));
            assertThat(init.uploadId()).isEqualTo(text(sample, "response", "upload_id"));
            assertThat(init.uploadUrl()).isEqualTo(text(sample, "response", "upload_url"));
        }));
        calls.put("complete_upload", new Call(List.of("uploadToS3", "completeUpload"), sample -> {
            byte[] bytes = sample.get("staged_bytes").asText().getBytes(StandardCharsets.UTF_8);
            String uploadUrl = text(resolved("init_upload"), "response", "upload_url");
            Path file = Files.write(dir.resolve("staged"), bytes);
            client.uploadToS3(uploadUrl, file, "text/csv");
            client.uploadToS3(uploadUrl, bytes, "text/csv");
            assertThat(stored).isEqualTo(bytes);
            String snapshotId = client.completeUpload(TENANT, text(sample, "path", "upload_id"),
                    text(sample, "request", "content_hash"),
                    sample.get("request").get("actual_size_bytes").asLong());
            assertThat(snapshotId).isEqualTo(text(sample, "response", "id"));
        }));
        calls.put("download_snapshot", new Call(List.of("downloadSnapshot", "downloadSnapshotTo"), sample -> {
            String snapshotId = text(sample, "path", "snapshot_id");
            LakeClient.SnapshotBytes bytes = client.downloadSnapshot(TENANT, snapshotId);
            assertThat(bytes.bytes()).isEqualTo(stored);
            assertThat(bytes.contentType()).isEqualTo(text(sample, "response", "content_type"));
            Path target = dir.resolve("downloaded");
            assertThat(client.downloadSnapshotTo(TENANT, snapshotId, target))
                    .isEqualTo(text(sample, "response", "content_type"));
            assertThat(Files.readAllBytes(target)).isEqualTo(stored);
        }));
        calls.put("storage_usage", new Call(List.of("storageUsage"), sample -> {
            LakeClient.StorageUsage usage = client.storageUsage(TENANT,
                    sample.get("query").get("dataset_limit").asInt());
            JsonNode response = sample.get("response");
            assertThat(usage.physicalBytes()).isEqualTo(response.get("physical_bytes").asLong());
            assertThat(usage.datasets()).hasSize(response.get("datasets").size());
        }));
        calls.put("snapshot_inventory", new Call(List.of("snapshotInventory"), sample -> {
            List<LakeClient.SnapshotInventoryItem> items = client.snapshotInventory(TENANT,
                    sample.get("query").get("limit").asInt(), sample.get("query").get("offset").asInt());
            assertThat(items).extracting(LakeClient.SnapshotInventoryItem::snapshotId)
                    .containsExactly(text(sample, "response", "0", "id"));
        }));
        calls.put("start_import", new Call(List.of("startImport"), sample -> {
            JsonNode source = sample.get("request").get("source");
            String jobId = client.startImport(TENANT,
                    UUID.fromString(text(sample, "request", "dataset_id")),
                    source.get("connection_string").asText(), source.get("query").asText());
            assertThat(jobId).isEqualTo(text(sample, "response", "job_id"));
        }));
        calls.put("lake_job", new Call(List.of("getLakeJob"), sample -> {
            LakeClient.LakeJob job = client.getLakeJob(TENANT, text(sample, "path", "job_id"));
            assertThat(job.status()).isEqualTo(text(sample, "response", "status"));
        }));

        Set<String> lakeClientMethods = Arrays.stream(LakeClient.class.getMethods())
                .map(Method::getName).collect(Collectors.toCollection(TreeSet::new));
        Set<String> exercised = calls.values().stream().flatMap(c -> c.clientMethods().stream())
                .collect(Collectors.toCollection(TreeSet::new));
        assertThat(exercised).as("LakeClient methods this test drives; a new one needs its contract entry")
                .isEqualTo(lakeClientMethods);
        assertThat(calls.keySet()).as("client calls without a contract entry")
                .isSubsetOf(routes.keySet());

        MDC.put(RequestTrace.CORRELATION_ID_KEY, "contract-correlation");
        MDC.put(RequestTrace.ACTOR_ID_KEY, ACTOR.toString());
        for (String name : routes.keySet()) {
            Call call = calls.get(name);
            if (call == null) {
                problems.add(name + ": a contract entry no client call exercises");
                continue;
            }
            problems.addAll(conforms(name + " sample request", routes.get(name).get("request"),
                    resolved(name).get("request")));
            problems.addAll(conforms(name + " sample response", routes.get(name).get("response"),
                    resolved(name).get("response")));
            try {
                call.step().run(resolved(name));
            } catch (Exception | AssertionError e) {
                problems.add(name + ": the client call failed: " + e
                        + (e.getCause() == null ? "" : " caused by " + e.getCause()));
            }
        }

        assertThat(problems).as("requests that broke the contract").isEmpty();
        assertThat(answered).as("contract entries the client reached").isEqualTo(routes.keySet());
    }

    private void handle(HttpExchange exchange) throws IOException {
        try (InputStream in = exchange.getRequestBody()) {
            byte[] body = in.readAllBytes();
            String path = exchange.getRequestURI().getPath();
            String method = exchange.getRequestMethod();
            if (path.startsWith(OBJECT_STORE)) {
                // The presigned PUT and GET go to the object store, whose contract is S3's, not the lake's.
                if (method.equals("PUT")) {
                    stored = body;
                }
                byte[] answer = method.equals("GET") ? stored : new byte[0];
                exchange.sendResponseHeaders(200, answer.length == 0 ? -1 : answer.length);
                if (answer.length > 0) {
                    exchange.getResponseBody().write(answer);
                }
                return;
            }
            String name = routeFor(method, path);
            if (name == null) {
                problems.add(method + " " + path + ": the client called a lake route the contract does not list");
                exchange.sendResponseHeaders(404, -1);
                return;
            }
            answered.add(name);
            JsonNode route = routes.get(name);
            JsonNode sample = resolved(name);
            check(name, route, sample, exchange, body);
            byte[] answer = json.writeValueAsBytes(sample.get("response"));
            exchange.getResponseHeaders().add("Content-Type", "application/json");
            exchange.sendResponseHeaders(route.get("status").asInt(), answer.length);
            exchange.getResponseBody().write(answer);
        } catch (RuntimeException e) {
            problems.add("the stub failed: " + e);
            throw e;
        } finally {
            exchange.close();
        }
    }

    private void check(String name, JsonNode route, JsonNode sample, HttpExchange exchange, byte[] body)
            throws IOException {
        String expectedPath = route.get("path").asText();
        for (Map.Entry<String, JsonNode> param : sample.get("path").properties()) {
            expectedPath = expectedPath.replace("{" + param.getKey() + "}", param.getValue().asText());
        }
        if (!exchange.getRequestURI().getPath().equals(expectedPath)) {
            problems.add(name + ": path " + exchange.getRequestURI().getPath() + ", expected " + expectedPath);
        }
        for (JsonNode header : route.get("headers")) {
            if (!exchange.getRequestHeaders().containsKey(header.asText())) {
                problems.add(name + ": header " + header.asText() + " missing");
            }
        }
        Map<String, String> query = query(exchange.getRequestURI().getRawQuery());
        JsonNode querySpec = route.get("query");
        Set<String> expectedKeys = new TreeSet<>();
        if (querySpec != null) {
            querySpec.fieldNames().forEachRemaining(expectedKeys::add);
            for (String key : expectedKeys) {
                String value = query.get(key);
                if (value != null && !value.equals(sample.get("query").get(key).asText())) {
                    problems.add(name + ": query " + key + "=" + value + ", expected "
                            + sample.get("query").get(key).asText());
                }
            }
        }
        if (!query.keySet().equals(expectedKeys)) {
            problems.add(name + ": query parameters " + query.keySet() + ", expected " + expectedKeys);
        }
        JsonNode requestSpec = route.get("request");
        if (requestSpec == null) {
            if (body.length > 0) {
                problems.add(name + ": a body where the contract has none");
            }
            return;
        }
        JsonNode sent = json.readTree(body);
        problems.addAll(conforms(name + " request", requestSpec, sent));
        if (!sent.equals(sample.get("request"))) {
            problems.add(name + ": body " + sent + ", expected " + sample.get("request"));
        }
    }

    private String routeFor(String method, String path) {
        for (Map.Entry<String, JsonNode> entry : routes.entrySet()) {
            JsonNode route = entry.getValue();
            String regex = Arrays.stream(route.get("path").asText().split("/", -1))
                    .map(segment -> segment.matches("\\{[a-z_]+}") ? "[^/]+" : Pattern.quote(segment))
                    .collect(Collectors.joining("/"));
            if (route.get("method").asText().equals(method) && path.matches(regex)) {
                return entry.getKey();
            }
        }
        return null;
    }

    /**
     * What is wrong with {@code value} against {@code spec}. Keys must match exactly: the stub
     * sends only what the contract lists, and the client must send only what the lake's side of
     * the contract sends too.
     */
    private static List<String> conforms(String where, JsonNode spec, JsonNode value) {
        List<String> found = new ArrayList<>();
        if (spec == null) {
            if (value != null) {
                found.add(where + ": present where the contract has nothing");
            }
            return found;
        }
        if (value == null) {
            found.add(where + ": missing");
        } else if (spec.isArray()) {
            if (!value.isArray()) {
                found.add(where + ": not a list");
            } else {
                for (int i = 0; i < value.size(); i++) {
                    found.addAll(conforms(where + "[" + i + "]", spec.get(0), value.get(i)));
                }
            }
        } else if (spec.isObject()) {
            if (!value.isObject()) {
                found.add(where + ": not an object");
                return found;
            }
            Set<String> expected = new TreeSet<>();
            spec.fieldNames().forEachRemaining(expected::add);
            Set<String> actual = new TreeSet<>();
            value.fieldNames().forEachRemaining(actual::add);
            if (!actual.equals(expected)) {
                found.add(where + ": fields " + actual + ", expected " + expected);
            }
            for (String key : expected) {
                found.addAll(conforms(where + "." + key, spec.get(key), value.get(key)));
            }
        } else if (!hasType(spec.asText(), value)) {
            found.add(where + ": " + value + " is not " + spec.asText());
        }
        return found;
    }

    private static boolean hasType(String type, JsonNode value) {
        if (value.isNull()) {
            return type.endsWith("|null");
        }
        return switch (type.replace("|null", "")) {
            case "string" -> value.isTextual();
            case "integer" -> value.isIntegralNumber();
            case "boolean" -> value.isBoolean();
            case "object" -> value.isObject();
            default -> false;
        };
    }

    /** A route's sample with its placeholders filled in. */
    private JsonNode resolved(String name) {
        return resolve(routes.get(name).get("sample"));
    }

    private static final Pattern PLACEHOLDER = Pattern.compile("\\{\\{([a-z_]+)(?:\\.([a-z_]+))?}}");

    private JsonNode resolve(JsonNode node) {
        if (node.isTextual()) {
            Matcher m = PLACEHOLDER.matcher(node.asText());
            StringBuilder out = new StringBuilder();
            while (m.find()) {
                String value = switch (m.group(1)) {
                    case "tenant" -> TENANT.toString();
                    case "base" -> base;
                    default -> resolved(m.group(1)).get("response").get(m.group(2)).asText();
                };
                m.appendReplacement(out, Matcher.quoteReplacement(value));
            }
            m.appendTail(out);
            return TextNode.valueOf(out.toString());
        }
        if (node.isObject()) {
            ObjectNode copy = json.createObjectNode();
            node.properties().forEach(e -> copy.set(e.getKey(), resolve(e.getValue())));
            return copy;
        }
        if (node.isArray()) {
            var copy = json.createArrayNode();
            node.forEach(item -> copy.add(resolve(item)));
            return copy;
        }
        return node;
    }

    private static String text(JsonNode node, String... path) {
        JsonNode at = node;
        for (String step : path) {
            at = at.isArray() ? at.get(Integer.parseInt(step)) : at.get(step);
        }
        return at.asText();
    }

    private static Map<String, String> query(String raw) {
        Map<String, String> out = new TreeMap<>();
        if (raw == null || raw.isEmpty()) {
            return out;
        }
        for (String pair : raw.split("&")) {
            String[] kv = pair.split("=", 2);
            out.put(URLDecoder.decode(kv[0], StandardCharsets.UTF_8),
                    kv.length > 1 ? URLDecoder.decode(kv[1], StandardCharsets.UTF_8) : "");
        }
        return out;
    }

    /** Gradle runs a module's tests in its own directory, so the repository root is found by walking up. */
    private JsonNode contract() throws IOException {
        Path at = Path.of("").toAbsolutePath();
        while (at != null && !Files.exists(at.resolve("settings.gradle"))) {
            at = at.getParent();
        }
        assertThat(at).as("repository root above " + Path.of("").toAbsolutePath()).isNotNull();
        return json.readTree(at.resolve("tests/sidecar_contract/lake_http_contract.json").toFile());
    }
}
