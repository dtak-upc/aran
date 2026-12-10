package edu.upc.dtak.aran.adapter.persistence;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.sun.net.httpserver.HttpServer;
import edu.upc.dtak.aran.core.util.Sha256;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.util.HexFormat;
import java.util.Random;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

/**
 * A data product's parquet goes to object storage from disk. Read into a byte array first, a
 * product larger than the free heap failed with OutOfMemoryError, and one over 2 GiB could never
 * upload at all.
 */
@DisplayName("HttpLakeClient uploads a file from disk")
class HttpLakeClientFileUploadTest {

    @TempDir
    Path dir;

    private Path randomFile(int size) throws Exception {
        byte[] content = new byte[size];
        new Random(11).nextBytes(content);
        Path file = dir.resolve("product.parquet");
        Files.write(file, content);
        return file;
    }

    @Test
    @DisplayName("the bytes the store receives are the file's, and hash to what the lake is told")
    void bytesArriveIntact() throws Exception {
        // Several megabytes and not a multiple of any buffer size, so a short or doubled block shows.
        Path file = randomFile(8 * 1024 * 1024 + 13);
        AtomicLong received = new AtomicLong();
        AtomicReference<String> receivedHash = new AtomicReference<>();
        AtomicReference<String> contentType = new AtomicReference<>();
        HttpServer server = HttpServer.create(new InetSocketAddress(InetAddress.getLoopbackAddress(), 0), 0);
        server.createContext("/upload", exchange -> {
            try (InputStream in = exchange.getRequestBody()) {
                MessageDigest digest = MessageDigest.getInstance("SHA-256");
                byte[] buffer = new byte[64 * 1024];
                long total = 0;
                for (int n = in.read(buffer); n >= 0; n = in.read(buffer)) {
                    digest.update(buffer, 0, n);
                    total += n;
                }
                received.set(total);
                receivedHash.set(HexFormat.of().formatHex(digest.digest()));
                contentType.set(exchange.getRequestHeaders().getFirst("Content-Type"));
            } catch (Exception e) {
                throw new java.io.IOException(e);
            }
            exchange.sendResponseHeaders(200, -1);
            exchange.close();
        });
        server.start();
        try {
            HttpLakeClient client = new HttpLakeClient("http://unused", "dev", new ObjectMapper(),
                    HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build());
            client.uploadToS3("http://127.0.0.1:" + server.getAddress().getPort() + "/upload",
                    file, "application/vnd.apache.parquet");
        } finally {
            server.stop(0);
        }
        assertThat(received.get()).isEqualTo(Files.size(file));
        assertThat(receivedHash.get()).isEqualTo(Sha256.hex(file));
        assertThat(contentType.get()).isEqualTo("application/vnd.apache.parquet");
    }

    @Test
    @DisplayName("the request body is published from the file, not from an array in the heap")
    @SuppressWarnings("unchecked")
    void publisherIsFileBased() throws Exception {
        Path file = randomFile(4096);
        HttpClient http = mock(HttpClient.class);
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(http.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class))).thenReturn(response);

        new HttpLakeClient("http://unused", "dev", new ObjectMapper(), http)
                .uploadToS3("http://garage/upload", file, "application/vnd.apache.parquet");

        ArgumentCaptor<HttpRequest> request = ArgumentCaptor.forClass(HttpRequest.class);
        verify(http).send(request.capture(), any(HttpResponse.BodyHandler.class));
        HttpRequest.BodyPublisher body = request.getValue().bodyPublisher().orElseThrow();
        // BodyPublishers.ofFile is the JDK's FilePublisher; ofByteArray would be ByteArrayPublisher.
        assertThat(body.getClass().getName()).endsWith("FilePublisher");
        assertThat(body.contentLength()).isEqualTo(4096L);
    }
}
