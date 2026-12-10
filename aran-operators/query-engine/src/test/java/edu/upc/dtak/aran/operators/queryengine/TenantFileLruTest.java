package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.util.Sha256;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThat;

/** The bookkeeping both caches share, driven directly rather than through a fill. */
class TenantFileLruTest {

    private static final UUID TENANT = UUID.fromString("11111111-1111-1111-1111-111111111111");

    private static String key(String entry) {
        return TenantFileLru.tenantDirectory(TENANT) + "/" + Sha256.hex(entry);
    }

    private static void write(Path root, String key, int bytes) throws Exception {
        Path file = root.resolve(key + ".parquet");
        Files.createDirectories(file.getParent());
        Files.write(file, new byte[bytes]);
    }

    @Test
    @DisplayName("a tenant's directory name is the SHA-256 hex of \"tenant:<id>\", so an upgrade finds the files an earlier build cached")
    void tenantDirectoryNameIsStable() {
        assertThat(TenantFileLru.tenantDirectory(TENANT))
                .isEqualTo("51e6eedd0f23bcd557a3af0c553255c19ba2ac4e5facefcb7838fbde1f344188");
    }

    @Test
    @DisplayName("eviction removes the least recently used entry from the index and its file from disk, and nothing else")
    void evictionDeletesTheLeastRecentlyUsedFile(@TempDir Path root) throws Exception {
        TenantFileLru lru = new TenantFileLru(root, 25, "test");
        for (String entry : new String[] {"a", "b", "c"}) {
            write(root, key(entry), 10);
        }
        lru.record(key("a"), 10);
        lru.record(key("b"), 10);
        lru.touchHit(key("a"));            // b is now the eldest by access
        lru.record(key("c"), 10);          // 30 bytes against a budget of 25

        lru.evictIfNeeded();

        assertThat(root.resolve(key("b") + ".parquet")).doesNotExist();
        assertThat(root.resolve(key("a") + ".parquet")).exists();
        assertThat(root.resolve(key("c") + ".parquet")).exists();
        assertThat(lru.stats()).containsEntry("entries", 2L).containsEntry("bytes", 20L)
                .containsEntry("hits", 1L).containsEntry("misses", 0L);
    }
}
