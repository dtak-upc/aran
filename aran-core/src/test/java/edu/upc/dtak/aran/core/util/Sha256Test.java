package edu.upc.dtak.aran.core.util;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Random;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("Sha256.hex — lowercase hex, the form the lake and the token table store")
class Sha256Test {

    private static final String HELLO = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

    @Test
    @DisplayName("bytes hash to the known lowercase digest")
    void bytes() {
        assertThat(Sha256.hex("hello".getBytes(StandardCharsets.UTF_8))).isEqualTo(HELLO);
    }

    @Test
    @DisplayName("a string hashes as its UTF-8 bytes")
    void text() {
        assertThat(Sha256.hex("hello")).isEqualTo(HELLO);
        assertThat(Sha256.hex("café")).isEqualTo(Sha256.hex("café".getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    @DisplayName("a byte below 0x10 keeps its leading zero: 64 characters, always")
    void leadingZeroKept() {
        assertThat(Sha256.hex("39"))
                .hasSize(64)
                .isEqualTo("0b918943df0962bc7a1824c0555a389347b4febdc7cf9d1254406d80ce44e3f9");
    }

    @Test
    @DisplayName("a file hashes as its bytes, across several read blocks")
    void file() throws Exception {
        byte[] content = new byte[200_003];
        new Random(7).nextBytes(content);
        Path file = Files.createTempFile("sha256-", ".bin");
        try {
            Files.write(file, content);
            assertThat(Sha256.hex(file)).isEqualTo(Sha256.hex(content));
        } finally {
            Files.deleteIfExists(file);
        }
    }
}
