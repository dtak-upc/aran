package edu.upc.dtak.aran.core.testing;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.file.Files;
import java.nio.file.Path;

/**
 * The repository root, for a test that reads files outside its own module: docs pages, shipped
 * fixtures, the frontend's corpus, other modules' sources. Gradle runs each module's tests in
 * that module's directory, so the root is found by walking up, not assumed.
 */
public final class RepoRoot {

    private RepoRoot() {
    }

    /** The nearest directory at or above the working directory that holds {@code settings.gradle}. */
    public static Path find() {
        Path dir = Path.of(System.getProperty("user.dir")).toAbsolutePath();
        while (dir != null && !Files.exists(dir.resolve("settings.gradle"))) {
            dir = dir.getParent();
        }
        assertThat(dir)
                .as("repository root (the directory holding settings.gradle) above " + System.getProperty("user.dir"))
                .isNotNull();
        return dir;
    }
}
