package edu.upc.dtak.aran.core.arch;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.testing.RepoRoot;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.List;
import java.util.stream.Stream;

/**
 * Every main-source file in the repository, read as text for the architecture tests that grep it.
 * Scope is {@code src/main/java} only: test sources open their own connections and write their
 * own literals freely.
 */
public final class MainSources {

    /** Modules that may contain a {@code src/main/java} tree. Named, not discovered, so a new
     *  module has to be added here deliberately — the alternative silently exempts it. aran-core's
     *  build.gradle declares the same roots as inputs of the test task. */
    public static final List<String> MODULE_ROOTS = List.of(
            "aran-core", "aran-application", "aran-adapters", "aran-operators", "aran-client");

    /** A main-source file: its path relative to the repository root, and its text. */
    public record Source(Path path, String text) {
    }

    private MainSources() {
    }

    /** Every main-source {@code .java} file except the ones named {@code exemptFileName}. */
    public static List<Source> scan(String exemptFileName) throws IOException {
        Path root = RepoRoot.find();
        List<Path> scanned = new ArrayList<>();
        List<Source> sources = new ArrayList<>();

        for (String module : MODULE_ROOTS) {
            Path moduleDir = root.resolve(module);
            if (!Files.isDirectory(moduleDir)) {
                continue;
            }
            try (Stream<Path> tree = Files.walk(moduleDir)) {
                List<Path> mainSources = tree
                        .filter(p -> p.toString().endsWith(".java"))
                        .filter(p -> p.toString().contains("/src/main/java/"))
                        .toList();
                for (Path source : mainSources) {
                    scanned.add(source);
                    if (source.getFileName().toString().equals(exemptFileName)) {
                        continue;
                    }
                    sources.add(new Source(root.relativize(source), Files.readString(source, StandardCharsets.UTF_8)));
                }
            }
        }

        // A path bug that scanned nothing would make every offender check pass while proving
        // nothing, which is the one way an architecture test fails silently.
        assertThat(scanned).as("main-source files scanned").hasSizeGreaterThan(200);
        return sources;
    }
}
