package edu.upc.dtak.aran.core.testing;

import static org.assertj.core.api.Assertions.assertThat;

import com.sun.net.httpserver.HttpServer;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.Arrays;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.zip.DataFormatException;
import java.util.zip.Deflater;
import java.util.zip.Inflater;

/**
 * The product Iceberg table the Python client reads ({@code aran-client/tests/fixtures/iceberg_product}),
 * served over HTTP from the test's JVM with its {@code file:///iceberg_product} locations rewritten
 * to the server, so a test can place the metadata and the data file on different hosts and watch
 * what the engine itself refuses. The Avro manifests are rewritten in place, so a server's base
 * must be exactly as long as the fixture's: {@link #hasFixtureLength} says whether it is.
 */
public final class IcebergFixtureServer {

    /** {@code PyIcebergFixtureGeneratorTest}'s base: every location in the fixture starts with it. */
    private static final String FIXTURE_BASE = "file:///iceberg_product";

    private IcebergFixtureServer() {
    }

    /** "http://127.0.0.1:" plus a five-digit port plus "/" is the only length that fits. */
    public static boolean hasFixtureLength(HttpServer server) {
        return base(server).length() == FIXTURE_BASE.length();
    }

    public static String base(HttpServer server) {
        return "http://127.0.0.1:" + server.getAddress().getPort() + "/";
    }

    /**
     * The fixture under {@code dir}, its metadata and manifests naming {@code metadataBase} and its
     * data file named under {@code dataBase}. The fixture's base has no trailing slash and the new
     * one has, so every path gains a second slash after the port; the server below reads the path
     * as written.
     */
    public static void publish(Path dir, String metadataBase, String dataBase) throws IOException {
        publish(dir, metadataBase, metadataBase, dataBase);
    }

    /**
     * As {@link #publish(Path, String, String)}, but the manifest list names the manifests under
     * {@code manifestBase}: a table whose manifests sit somewhere its own location does not cover.
     * The manifests are written under {@code dir} too; a test serves them from wherever it means.
     */
    public static void publish(Path dir, String metadataBase, String manifestBase, String dataBase)
            throws IOException {
        Path fixture = RepoRoot.find().resolve("aran-client/tests/fixtures/iceberg_product");
        Files.createDirectories(dir.resolve("metadata"));
        Files.writeString(dir.resolve("metadata/v1.metadata.json"),
                Files.readString(fixture.resolve("metadata/v1.metadata.json"))
                        .replace(FIXTURE_BASE, metadataBase));
        try (var avro = Files.newDirectoryStream(fixture.resolve("metadata"), "*.avro")) {
            for (Path file : avro) {
                String name = file.getFileName().toString();
                // The manifest list is the snap- file; the manifests it lists are the others.
                String listed = name.startsWith("snap-") ? manifestBase : metadataBase;
                Files.write(dir.resolve("metadata").resolve(name),
                        rewriteAvro(Files.readAllBytes(file), Map.of(
                                FIXTURE_BASE + "/metadata", listed + "/metadata",
                                FIXTURE_BASE + "/data", dataBase + "/data")));
            }
        }
        publishData(dir);
    }

    /** The fixture's one manifest file, under {@code metadata/} wherever it is published. */
    public static String manifestName() throws IOException {
        Path metadata = RepoRoot.find().resolve("aran-client/tests/fixtures/iceberg_product/metadata");
        try (var manifests = Files.newDirectoryStream(metadata, "*-m*.avro")) {
            return manifests.iterator().next().getFileName().toString();
        }
    }

    public static void publishData(Path dir) throws IOException {
        Path fixture = RepoRoot.find().resolve("aran-client/tests/fixtures/iceberg_product");
        Files.createDirectories(dir.resolve("data"));
        Files.copy(fixture.resolve("data/data.parquet"), dir.resolve("data/data.parquet"),
                StandardCopyOption.REPLACE_EXISTING);
    }

    /** A loopback server for the files under {@code root}; the caller stops it. */
    public static HttpServer serve(Path root) throws IOException {
        return serve(root, Set.of(), new ConcurrentHashMap<>());
    }

    /**
     * As {@link #serve(Path)}, but a file whose name is in {@code notFound} answers 404 though it
     * exists, and every request is counted in {@code requests}: a GET under the file's name, any
     * other method under the method, a space and the name ({@code "HEAD v1.metadata.json"}).
     */
    public static HttpServer serve(Path root, Set<String> notFound,
                                   ConcurrentMap<String, AtomicInteger> requests) throws IOException {
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/", exchange -> {
            // The raw target, not getPath(): "//metadata/x" would parse as an authority.
            String name = exchange.getRequestURI().toString().replaceFirst("^/+", "");
            Path file = root.resolve(name).normalize();
            String fileName = file.getFileName() == null ? "" : file.getFileName().toString();
            String counted = "GET".equals(exchange.getRequestMethod()) ? fileName
                    : exchange.getRequestMethod() + " " + fileName;
            requests.computeIfAbsent(counted, k -> new AtomicInteger()).incrementAndGet();
            if (!file.startsWith(root) || !Files.isRegularFile(file) || notFound.contains(fileName)) {
                exchange.sendResponseHeaders(404, -1);
                exchange.close();
                return;
            }
            byte[] body = Files.readAllBytes(file);
            exchange.getResponseHeaders().set("Content-Type", "application/octet-stream");
            if ("HEAD".equals(exchange.getRequestMethod())) {
                exchange.getResponseHeaders().set("Content-Length", Long.toString(body.length));
                exchange.sendResponseHeaders(200, -1);
            } else {
                exchange.sendResponseHeaders(200, body.length);
                try (OutputStream out = exchange.getResponseBody()) {
                    out.write(body);
                }
            }
            exchange.close();
        });
        server.start();
        return server;
    }

    /**
     * Replaces strings of equal length inside an Avro container whose blocks are deflated, which
     * keeps every length prefix in the records valid. Enough for the fixture, not a general tool.
     */
    private static byte[] rewriteAvro(byte[] avro, Map<String, String> replacements) {
        int[] pos = {4};
        long entries;
        while ((entries = readLong(avro, pos)) != 0) {
            if (entries < 0) {
                entries = -entries;
                readLong(avro, pos);
            }
            for (long i = 0; i < 2 * entries; i++) {
                int length = (int) readLong(avro, pos);
                pos[0] += length;
            }
        }
        byte[] sync = Arrays.copyOfRange(avro, pos[0], pos[0] + 16);
        pos[0] += 16;
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        out.write(avro, 0, pos[0]);
        while (pos[0] < avro.length) {
            long count = readLong(avro, pos);
            int size = (int) readLong(avro, pos);
            String block = new String(inflate(Arrays.copyOfRange(avro, pos[0], pos[0] + size)),
                    StandardCharsets.ISO_8859_1);
            pos[0] = pos[0] + size + 16;
            for (Map.Entry<String, String> r : replacements.entrySet()) {
                assertThat(r.getValue()).hasSameSizeAs(r.getKey());
                block = block.replace(r.getKey(), r.getValue());
            }
            byte[] deflated = deflate(block.getBytes(StandardCharsets.ISO_8859_1));
            writeLong(out, count);
            writeLong(out, deflated.length);
            out.writeBytes(deflated);
            out.writeBytes(sync);
        }
        return out.toByteArray();
    }

    private static long readLong(byte[] b, int[] pos) {
        long n = 0;
        int shift = 0;
        int c;
        do {
            c = b[pos[0]++] & 0xff;
            n |= (long) (c & 0x7f) << shift;
            shift += 7;
        } while ((c & 0x80) != 0);
        return (n >>> 1) ^ -(n & 1);
    }

    private static void writeLong(ByteArrayOutputStream out, long value) {
        long n = (value << 1) ^ (value >> 63);
        while ((n & ~0x7fL) != 0) {
            out.write((int) ((n & 0x7f) | 0x80));
            n >>>= 7;
        }
        out.write((int) n);
    }

    private static byte[] inflate(byte[] raw) {
        Inflater inflater = new Inflater(true);
        inflater.setInput(raw);
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        try {
            while (!inflater.finished()) {
                int n = inflater.inflate(buf);
                if (n == 0 && inflater.needsInput()) {
                    break;
                }
                out.write(buf, 0, n);
            }
        } catch (DataFormatException e) {
            throw new IllegalStateException(e);
        } finally {
            inflater.end();
        }
        return out.toByteArray();
    }

    private static byte[] deflate(byte[] plain) {
        Deflater deflater = new Deflater(Deflater.DEFAULT_COMPRESSION, true);
        deflater.setInput(plain);
        deflater.finish();
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        while (!deflater.finished()) {
            out.write(buf, 0, deflater.deflate(buf));
        }
        deflater.end();
        return out.toByteArray();
    }
}
