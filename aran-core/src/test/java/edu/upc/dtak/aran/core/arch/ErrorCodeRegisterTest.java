package edu.upc.dtak.aran.core.arch;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.testing.RepoRoot;
import java.io.IOException;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeMap;
import java.util.TreeSet;
import java.util.function.Predicate;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The register of error codes ({@code aran-core/src/main/resources/aran/error-codes.json}) and
 * the main sources agree: every code the server can hand a client is listed, and every listed
 * code is still handed out somewhere.
 *
 * <p>A code reaches a client through one of these mechanisms, and each is a row of
 * {@link #MECHANISMS}:
 * <ul>
 *   <li>an operator's result: {@code OperatorResult.failure(code, …)} (also inside the operators'
 *       private failure carriers), {@code new OperatorResult(false, code, …)}, and the fallback a
 *       relay names when a result carries none, {@code result.errorCodeOr(code)};</li>
 *   <li>an exception that carries its own code: {@code ConflictException} and its subclasses
 *       (their {@code super(code, …)}), {@code QueryFailedException}, {@code JobFailureException};</li>
 *   <li>what a thrown exception becomes on the operation route and on a job row:
 *       {@code UserFacingError}'s constructor and the arms of its switch;</li>
 *   <li>the REST problem body: {@code ApiExceptionHandler.problem(status, title, detail, code)},
 *       which the Iceberg routes reuse as they are;</li>
 *   <li>a job row written without an exception: {@code JobService}'s {@code terminal(…)}, the
 *       startup sweep's {@code failOrphaned(code, …)}, and a compile run's default code
 *       ({@code IntegrationModelService.executeRun});</li>
 *   <li>an {@code errorCode} member written into a map by hand ({@code put("errorCode", code)}).</li>
 * </ul>
 * The code itself is a string literal or a {@code static final String} constant, resolved
 * through the file that declares it. An argument that is any other expression relays a code one
 * of the rows above already set, and is not followed.
 *
 * <p>How a new code escapes this test: through a new mechanism (an exception type with its own
 * code, a new body builder, a code assembled from pieces, or a code read from configuration).
 * Add its row here when you add it. The JDBC route needs no row of its own: it names a failure
 * by the rows above (a relayed {@code QueryFailedException}, {@code UserFacingError}).
 */
class ErrorCodeRegisterTest {

    static final String REGISTER = "aran-core/src/main/resources/aran/error-codes.json";

    private static final Pattern CODE = Pattern.compile("[A-Z][A-Z0-9]*(_[A-Z0-9]+)*");
    private static final Pattern CONSTANT = Pattern.compile(
            "static\\s+final\\s+String\\s+([A-Z][A-Z0-9_]*)\\s*=\\s*\"([^\"]*)\"\\s*;");
    private static final Pattern CONSTANT_REF = Pattern.compile("(?:[\\w.]*?(\\w+)\\.)?([A-Z][A-Z0-9_]*)");

    /**
     * Literals in a code position that are not codes. Each is read as something else; keep this
     * list short, since every entry is a place a code could hide.
     */
    private static final Map<String, String> LOOK_ALIKES = Map.of(
            // WrapperVerdicts uses errorCodeOr only to fall back to a message for its log line.
            "unknown error", "a message, not a code");

    /** Where a code is set: a call, which argument holds it, and which files the call means it in. */
    record Mechanism(String call, int argument, Predicate<String> inFile, String requiredFirstArgument) {
        Mechanism(String call, int argument) {
            this(call, argument, file -> true, null);
        }

        Mechanism(String call, int argument, Predicate<String> inFile) {
            this(call, argument, inFile, null);
        }
    }

    static final List<Mechanism> MECHANISMS = List.of(
            new Mechanism("failure", 0),
            new Mechanism("new OperatorResult", 1),
            new Mechanism("errorCodeOr", 0),
            new Mechanism("new ConflictException", 0),
            new Mechanism("new PromoteConflictException", 0),
            new Mechanism("new QueryFailedException", 0),
            new Mechanism("new JobFailureException", 0),
            new Mechanism("super", 0, text -> text.contains("extends ConflictException")),
            new Mechanism("new UserFacingError", 0),
            new Mechanism("->", -1, text -> text.contains("record UserFacingError(")),
            new Mechanism("problem", 3, text -> text.contains("class ApiExceptionHandler")),
            new Mechanism("terminal", 3, text -> text.contains("public class JobService")),
            new Mechanism("failOrphaned", 0),
            new Mechanism("executeRun", 6, text -> text.contains("class IntegrationModelService")),
            new Mechanism("put", 1, file -> true, "\"errorCode\""),
            new Mechanism("setProperty", 1, file -> true, "\"errorCode\""));

    private static List<MainSources.Source> sources;
    private static Map<String, Set<String>> register;

    @BeforeAll
    static void read() throws IOException {
        sources = MainSources.scan("");
        register = registerCodes();
    }

    @Test
    @DisplayName("every error code the main sources can emit is in the register")
    void everyEmittedCodeIsRegistered() {
        Map<String, List<String>> emitted = emittedCodes(sources);
        Map<String, List<String>> missing = new TreeMap<>(emitted);
        missing.keySet().removeAll(register.keySet());
        assertThat(missing)
                .as("codes the server can answer with that " + REGISTER + " does not list (code → where)")
                .isEmpty();
    }

    @Test
    @DisplayName("every code in the register is still emitted by the main sources")
    void everyRegisteredCodeIsEmitted() {
        Set<String> stale = new TreeSet<>(register.keySet());
        stale.removeAll(emittedCodes(sources).keySet());
        assertThat(stale).as("codes " + REGISTER + " lists that nothing emits").isEmpty();
    }

    @Test
    @DisplayName("every register entry says where it travels, what it means and what to do")
    void everyEntryIsComplete() {
        assertThat(register).hasSizeGreaterThan(40);
        register.forEach((code, missingFields) ->
                assertThat(missingFields).as("empty fields of " + code).isEmpty());
    }

    @Test
    @DisplayName("the outage code's meaning names every service that raises it, in the words the answer uses")
    void outageMeaningNamesEveryComponent() throws IOException {
        JsonNode root = new ObjectMapper().readTree(Files.readString(RepoRoot.find().resolve(REGISTER)));
        String meaning = "";
        for (JsonNode entry : root.path("codes")) {
            if (entry.path("code").asText().equals(
                    edu.upc.dtak.aran.core.service.DependencyUnavailableException.ERROR_CODE)) {
                meaning = entry.path("meaning").asText();
            }
        }
        for (var component : edu.upc.dtak.aran.core.service.DependencyUnavailableException.Component.values()) {
            assertThat(meaning).as(component.name()).contains(component.description());
        }
        // Nothing else raises it: a source or the profiling service that is down answers its own code.
        assertThat(meaning).doesNotContain("profiling").doesNotContain("source");
    }

    @Test
    @DisplayName("a code a new emitter sets is found by the scan")
    void theScanFindsANewEmitter() {
        List<MainSources.Source> withFake = new ArrayList<>(sources);
        withFake.add(new MainSources.Source(java.nio.file.Path.of("Fake.java"),
                "class Fake { static final String CODE = \"FAKE_REFUSAL\";\n"
                        + "  Object a() { return OperatorResult.failure(\n  CODE, \"no\"); }\n"
                        + "  void b() { throw new ConflictException(\"FAKE_CONFLICT\", \"no\"); } }"));
        assertThat(emittedCodes(withFake)).containsKeys("FAKE_REFUSAL", "FAKE_CONFLICT");
    }

    /** Code → the fields of its entry that are missing or empty. */
    private static Map<String, Set<String>> registerCodes() throws IOException {
        JsonNode root = new ObjectMapper().readTree(Files.readString(RepoRoot.find().resolve(REGISTER)));
        Map<String, Set<String>> codes = new TreeMap<>();
        for (JsonNode entry : root.path("codes")) {
            String code = entry.path("code").asText();
            assertThat(codes).as("codes listed twice").doesNotContainKey(code);
            Set<String> missing = new TreeSet<>();
            for (String field : List.of("status", "doors", "meaning", "remedy")) {
                JsonNode value = entry.path(field);
                if (value.isMissingNode() || value.isEmpty() && !value.isTextual()
                        || value.isTextual() && value.asText().isBlank()) {
                    missing.add(field);
                }
            }
            codes.put(code, missing);
        }
        return codes;
    }

    /** Code → the files that set it. */
    static Map<String, List<String>> emittedCodes(List<MainSources.Source> sources) {
        Map<String, Map<String, String>> constantsByClass = new HashMap<>();
        Map<String, Set<String>> constantsByName = new HashMap<>();
        for (MainSources.Source source : sources) {
            String className = source.path().getFileName().toString().replace(".java", "");
            Matcher m = CONSTANT.matcher(source.text());
            while (m.find()) {
                constantsByClass.computeIfAbsent(className, k -> new HashMap<>()).put(m.group(1), m.group(2));
                constantsByName.computeIfAbsent(m.group(1), k -> new TreeSet<>()).add(m.group(2));
            }
        }

        Map<String, List<String>> emitted = new TreeMap<>();
        List<String> unresolved = new ArrayList<>();
        for (MainSources.Source source : sources) {
            String text = withoutComments(source.text());
            String className = source.path().getFileName().toString().replace(".java", "");
            for (Mechanism mechanism : MECHANISMS) {
                if (!mechanism.inFile().test(source.text())) {
                    continue;
                }
                for (String expression : argumentsAt(text, mechanism)) {
                    for (String code : resolve(expression, className, constantsByClass, constantsByName)) {
                        if (code.startsWith("?")) {
                            unresolved.add(source.path() + ": " + code.substring(1));
                        } else if (!CODE.matcher(code).matches()) {
                            if (!LOOK_ALIKES.containsKey(code)) {
                                unresolved.add(source.path() + ": not a code: \"" + code + "\"");
                            }
                        } else {
                            emitted.computeIfAbsent(code, k -> new ArrayList<>()).add(source.path().toString());
                        }
                    }
                }
            }
        }
        assertThat(unresolved).as("code arguments the scan could not read").isEmpty();
        return emitted;
    }

    /** The code argument of every call {@code mechanism} names in {@code text}. */
    private static List<String> argumentsAt(String text, Mechanism mechanism) {
        List<String> found = new ArrayList<>();
        if (mechanism.argument() < 0) {
            Matcher arm = Pattern.compile("->\\s*([^;{]+);").matcher(text);
            while (arm.find()) {
                found.add(arm.group(1));
            }
            return found;
        }
        Matcher m = Pattern.compile("(?<!\\w)" + mechanism.call().replace("new ", "new\\s+") + "\\s*\\(")
                .matcher(text);
        while (m.find()) {
            List<String> args = arguments(text, m.end());
            if (mechanism.requiredFirstArgument() != null
                    && (args.isEmpty() || !args.get(0).equals(mechanism.requiredFirstArgument()))) {
                continue;
            }
            if (args.size() > mechanism.argument()) {
                found.add(args.get(mechanism.argument()));
            }
        }
        return found;
    }

    /** The top-level arguments of the call whose opening parenthesis ends at {@code start}. */
    private static List<String> arguments(String text, int start) {
        List<String> args = new ArrayList<>();
        int depth = 0;
        StringBuilder current = new StringBuilder();
        for (int i = start; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '"' || c == '\'') {
                int end = c == '"' ? endOfString(text, i) : endOfChar(text, i);
                current.append(text, i, end);
                i = end - 1;
                continue;
            }
            if (c == '(' || c == '[' || c == '{') {
                depth++;
            } else if (c == ')' || c == ']' || c == '}') {
                if (depth == 0) {
                    break;
                }
                depth--;
            } else if (c == ',' && depth == 0) {
                args.add(current.toString().trim());
                current.setLength(0);
                continue;
            }
            current.append(c);
        }
        if (!current.toString().isBlank()) {
            args.add(current.toString().trim());
        }
        return args;
    }

    private static int endOfString(String text, int quote) {
        if (text.startsWith("\"\"\"", quote)) {
            int end = text.indexOf("\"\"\"", quote + 3);
            return end < 0 ? text.length() : end + 3;
        }
        int i = quote + 1;
        while (i < text.length() && text.charAt(i) != '"') {
            i += text.charAt(i) == '\\' ? 2 : 1;
        }
        return Math.min(i + 1, text.length());
    }

    private static int endOfChar(String text, int quote) {
        int end = text.indexOf('\'', quote + (text.charAt(Math.min(quote + 1, text.length() - 1)) == '\\' ? 3 : 2));
        return end < 0 ? text.length() : end + 1;
    }

    /**
     * The codes an argument expression names: a literal, a constant, or either arm of a ternary.
     * Anything else relays a code set elsewhere and yields nothing; an unknown constant yields
     * "?" and its name, which fails the scan.
     */
    private static List<String> resolve(String expression, String className,
                                        Map<String, Map<String, String>> byClass,
                                        Map<String, Set<String>> byName) {
        String e = expression.trim();
        int question = e.indexOf('?');
        if (question > 0 && !e.startsWith("\"")) {
            int colon = e.lastIndexOf(':');
            List<String> both = new ArrayList<>(resolve(e.substring(question + 1, colon), className, byClass, byName));
            both.addAll(resolve(e.substring(colon + 1), className, byClass, byName));
            return both;
        }
        if (e.startsWith("\"") && e.endsWith("\"") && e.indexOf('"', 1) == e.length() - 1) {
            return List.of(e.substring(1, e.length() - 1));
        }
        Matcher ref = CONSTANT_REF.matcher(e);
        if (!ref.matches()) {
            return List.of();
        }
        String owner = ref.group(1) != null ? ref.group(1) : className;
        String name = ref.group(2);
        String value = byClass.getOrDefault(owner, Map.of()).get(name);
        if (value == null) {
            Set<String> candidates = byName.getOrDefault(name, Set.of());
            if (candidates.size() != 1) {
                return List.of("?" + e);
            }
            value = candidates.iterator().next();
        }
        return List.of(value);
    }

    /** {@code text} with its comments blanked, so a code named in a comment is not counted. */
    private static String withoutComments(String text) {
        StringBuilder out = new StringBuilder(text.length());
        for (int i = 0; i < text.length(); i++) {
            char c = text.charAt(i);
            if (c == '"') {
                int end = endOfString(text, i);
                out.append(text, i, end);
                i = end - 1;
            } else if (c == '\'') {
                int end = endOfChar(text, i);
                out.append(text, i, end);
                i = end - 1;
            } else if (text.startsWith("//", i)) {
                int end = text.indexOf('\n', i);
                i = (end < 0 ? text.length() : end) - 1;
            } else if (text.startsWith("/*", i)) {
                int end = text.indexOf("*/", i + 2);
                i = (end < 0 ? text.length() : end + 2) - 1;
                out.append(' ');
            } else {
                out.append(c);
            }
        }
        return out.toString();
    }
}
