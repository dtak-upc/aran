package edu.upc.dtak.aran.operators.queryengine.oql;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.testing.RepoRoot;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.TreeSet;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.fail;

/**
 * Every OQL statement the workbench WRITES parses, and names exactly the classes it meant to.
 *
 * <p>The browser has no OQL grammar of its own (D6 — no TypeScript parser); it writes OQL in four
 * places: the blank tab's examples, a completion or a did-you-mean (a name written at the caret),
 * the builder, and Format. {@code aran-web/src/lib/oqlCorpus.ts} runs each of them over catalogs
 * with awkward names — keyword-spelled, dashed, spaced, a name holding a quote — and checks the
 * result into {@code oqlCorpus.generated.json}, which {@code oqlCorpus.test.ts} keeps equal to
 * what the writers produce. This reads that file, so a writer that starts emitting OQL the one
 * grammar refuses fails here, without Docker, instead of on a user's Run (the
 * {@link E2eOqlCorpusTest} precedent, for what the frontend writes rather than what the specs send).
 */
class FrontendOqlCorpusTest {

    @Test
    @DisplayName("every OQL statement the workbench writes parses, and names the classes its writer meant")
    void everyWrittenStatementParses() throws IOException {
        Path file = RepoRoot.find().resolve("aran-web/src/lib/oqlCorpus.generated.json");
        assertThat(file).as("the frontend's generated corpus").isRegularFile();
        JsonNode corpus = new ObjectMapper().readTree(Files.readString(file));
        // A floor against a corpus that silently emptied and passed vacuously, not a count to keep.
        assertThat(corpus.size()).as("statements in the corpus").isGreaterThanOrEqualTo(20);

        List<String> failures = new ArrayList<>();
        for (JsonNode entry : corpus) {
            String source = entry.get("source").asText();
            String oql = entry.get("oql").asText();
            Set<String> meant = new TreeSet<>();
            entry.get("classes").forEach(c -> meant.add(c.asText()));
            try {
                Set<String> named = new TreeSet<>(classesNamed(OqlParser.parse(oql)));
                if (!named.equals(meant)) {
                    failures.add(source + ": names " + named + ", meant " + meant + "\n    " + oql.replace("\n", "\n    "));
                }
            } catch (OqlParser.OqlParseException e) {
                failures.add(source + ": " + e.getMessage() + "\n    " + oql.replace("\n", "\n    "));
            }
        }
        if (!failures.isEmpty()) {
            fail("OQL the workbench writes that the parser refuses or reads differently:\n" + String.join("\n", failures));
        }
    }

    /** The classes a parsed query names: its FROM path (or single class) and its projections. */
    private static Set<String> classesNamed(OqlQuery q) {
        Set<String> names = new LinkedHashSet<>();
        if (q.explicitFrom() != null) names.add(q.explicitFrom());
        for (OqlQuery.PathStep step : q.path()) {
            names.add(step.sourceClass());
            names.add(step.targetClass());
        }
        for (OqlQuery.Projection p : q.select()) {
            if (p.className() != null) names.add(p.className());
        }
        return names;
    }
}
