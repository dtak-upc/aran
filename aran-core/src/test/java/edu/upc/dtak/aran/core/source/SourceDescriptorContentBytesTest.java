package edu.upc.dtak.aran.core.source;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

@DisplayName("SourceDescriptor.contentBytes — a file source read whole, refused past an array's size")
class SourceDescriptorContentBytesTest {

    @TempDir
    Path dir;

    @Test
    @DisplayName("a file source's content is the file's bytes")
    void readsTheFile() throws IOException {
        Path file = Files.writeString(dir.resolve("s.csv"), "a,b\n1,2\n");
        SourceDescriptor d = SourceDescriptor.ofSnapshotFile("ds", "s.csv", "snap", "text/csv",
                "s.csv", null, file);

        assertThat(d.contentBytes()).isEqualTo("a,b\n1,2\n".getBytes(StandardCharsets.UTF_8));
    }

    @Test
    @DisplayName("a file larger than an array can hold fails with its size, not an OutOfMemoryError")
    void refusesAFileTooLargeForAnArray() throws IOException {
        // Sparse: the length is set without writing the bytes, so the test costs no disk.
        Path file = dir.resolve("big.data");
        try (RandomAccessFile raf = new RandomAccessFile(file.toFile(), "rw")) {
            raf.setLength(SourceDescriptor.MAX_IN_MEMORY_BYTES + 1);
        }
        SourceDescriptor d = SourceDescriptor.ofSnapshotFile("ds", "big", "snap", "text/csv",
                "big.csv", null, file);

        assertThatThrownBy(d::contentBytes)
                .isInstanceOf(IOException.class)
                .hasMessageContaining(Long.toString(SourceDescriptor.MAX_IN_MEMORY_BYTES + 1))
                .hasMessageContaining("too large to read into memory");
    }
}
