package edu.upc.dtak.aran.operators.bootstrapping;

import edu.upc.dtak.aran.core.testing.RepoRoot;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.MethodSource;

import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.stream.Stream;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * The JSON bootstrap was rewritten from "describe the first record" to "merge every record's
 * shape". On a document whose records all share one shape the two must agree triple for triple:
 * the drift fingerprint, every mapping and every wrapper are keyed on these IRIs, so a reshaped
 * graph for an unchanged document would read as a breaking change at the next refresh. The
 * {@code .nt} files were written by the first-record implementation before it was replaced.
 */
class JsonBootstrapBaselineTest {

    static Map<String, String> inlineCases() {
        Map<String, String> c = new LinkedHashMap<>();
        c.put("flat", "{\"id\":1,\"name\":\"Alice\",\"active\":true}");
        c.put("primitives", "{\"count\":42,\"ratio\":3.14,\"flag\":false,\"huge\":1e30,\"s\":\"x\"}");
        c.put("null-value", "{\"optional\":null,\"id\":1}");
        c.put("nested-object",
                "{\"id\":1,\"address\":{\"street\":\"Main St\",\"zip\":\"08001\",\"geo\":{\"lat\":1.5}}}");
        c.put("array-of-objects",
                "{\"tags\":[{\"name\":\"rdf\",\"count\":10,\"sub\":[{\"k\":\"v\"}]}],\"id\":3}");
        c.put("array-of-primitives", "{\"scores\":[1,2,3],\"id\":\"a\"}");
        c.put("empty-array", "{\"items\":[],\"id\":1}");
        c.put("root-array", "[{\"id\":1,\"email\":\"a@b.com\"},{\"id\":2,\"email\":\"c@d.com\"}]");
        c.put("odd-keys", "{\"a b\":1,\"Price (EUR)\":2.5,\"nested obj\":{\"x y\":true}}");
        c.put("empty-object", "{\"meta\":{},\"id\":1}");
        return c;
    }

    static Stream<String> cases() {
        Stream<String> shipped = Stream.of("demo/seminar/researchers.json",
                "demo/seminar/semantic_papers.json", "aran-web/e2e/data/dblp_papers.json",
                "aran-web/e2e/data/semantic_papers.json", "aran-web/e2e/data/wikidata_researchers.json");
        return Stream.concat(inlineCases().keySet().stream(), shipped);
    }

    private static byte[] bytesOf(String name) throws Exception {
        String inline = inlineCases().get(name);
        if (inline != null) return inline.getBytes(StandardCharsets.UTF_8);
        return Files.readAllBytes(RepoRoot.find().resolve(name));
    }

    private static String fileOf(String name) {
        return name.replaceAll("[^A-Za-z0-9.-]", "_") + ".nt";
    }

    @ParameterizedTest(name = "{0}")
    @MethodSource("cases")
    @DisplayName("a document whose records share one shape bootstraps to the same graph as before")
    void sameGraphAsTheFirstRecordImplementation(String name) throws Exception {
        Model actual = new JsonBootstrap().bootstrap("ds-1", "people", "snap-1", bytesOf(name));
        Model expected = ModelFactory.createDefaultModel();
        try (InputStream in = getClass().getResourceAsStream("/json-bootstrap-baseline/" + fileOf(name))) {
            assertThat(in).as("baseline for " + name).isNotNull();
            expected.read(in, null, "N-TRIPLES");
        }
        assertThat(actual.isIsomorphicWith(expected))
                .as("graph for %s differs from the first-record baseline", name).isTrue();
    }
}
