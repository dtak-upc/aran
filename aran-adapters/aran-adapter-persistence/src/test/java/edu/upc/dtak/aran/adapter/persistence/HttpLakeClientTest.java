package edu.upc.dtak.aran.adapter.persistence;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.service.DependencyUnavailableException;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.mockito.Mock;
import org.mockito.junit.jupiter.MockitoExtension;
import org.slf4j.MDC;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.*;

@ExtendWith(MockitoExtension.class)
@DisplayName("HttpLakeClient Tests")
class HttpLakeClientTest {

    @Mock
    private HttpClient httpClient;

    private ObjectMapper objectMapper;
    private HttpLakeClient client;

    @BeforeEach
    void setUp() {
        objectMapper = new ObjectMapper();
        client = new HttpLakeClient("http://localhost:8085", "dev-secret", objectMapper, httpClient);
    }

    @Test
    @DisplayName("initUpload returns upload details successfully when lake responds 200")
    @SuppressWarnings("unchecked")
    void init_upload_success() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn("""
                {
                  "upload_id": "upload-123",
                  "upload_url": "http://garage/upload-123"
                }
                """);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        UUID tenantId = UUID.randomUUID();
        UUID datasetId = UUID.randomUUID();
        LakeClient.InitUploadResponse res = client.initUpload(tenantId, datasetId, 1024, "text/csv");

        assertThat(res.uploadId()).isEqualTo("upload-123");
        assertThat(res.uploadUrl()).isEqualTo("http://garage/upload-123");
        assertThat(res.contentType()).isEqualTo("text/csv");
    }

    @Test
    @DisplayName("initUpload throws exception when status code is not 200/201")
    @SuppressWarnings("unchecked")
    void init_upload_failure() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(500);
        when(response.body()).thenReturn("Internal Server Error");
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        assertThatThrownBy(() -> client.initUpload(UUID.randomUUID(), UUID.randomUUID(), 1024, "text/csv"))
                .isInstanceOf(RuntimeException.class)
                // A status the lake answered is not the lake being unreachable.
                .isNotInstanceOf(DependencyUnavailableException.class)
                .hasMessageContaining("Lake init upload failed");
    }

    @Test
    @DisplayName("a lake that refuses the connection is the lake being unavailable, on every kind of call")
    void refused_connection_is_unavailable() throws Exception {
        int closedPort;
        try (var socket = new java.net.ServerSocket(0, 1, java.net.InetAddress.getLoopbackAddress())) {
            closedPort = socket.getLocalPort();
        }
        HttpLakeClient unreachable = new HttpLakeClient("http://127.0.0.1:" + closedPort, "dev-secret",
                objectMapper, HttpClient.newHttpClient());
        UUID tenant = UUID.randomUUID();

        for (org.assertj.core.api.ThrowableAssert.ThrowingCallable call
                : java.util.List.<org.assertj.core.api.ThrowableAssert.ThrowingCallable>of(
                        () -> unreachable.initUpload(tenant, UUID.randomUUID(), 1, "text/csv"),
                        () -> unreachable.storageUsage(tenant, 10),
                        () -> unreachable.downloadSnapshot(tenant, "snap-1"),
                        () -> unreachable.getLakeJob(tenant, "job-1"))) {
            assertThatThrownBy(call)
                    .isInstanceOf(DependencyUnavailableException.class)
                    .extracting(e -> ((DependencyUnavailableException) e).component())
                    .isEqualTo(DependencyUnavailableException.Component.LAKE);
        }
    }

    @Test
    @DisplayName("a local write failure during a download is not the lake being unavailable")
    @SuppressWarnings("unchecked")
    void local_disk_failure_is_not_unavailable() throws Exception {
        HttpResponse<String> presignResp = mock(HttpResponse.class);
        when(presignResp.statusCode()).thenReturn(200);
        when(presignResp.body()).thenReturn("""
                {"download_url":"http://garage/file.csv","content_type":"text/csv"}
                """);
        // The file body handler's write fails: the HTTP client reports it as a plain IOException.
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(presignResp)
                .thenThrow(new java.io.IOException("No space left on device"));

        assertThatThrownBy(() -> client.downloadSnapshotTo(UUID.randomUUID(), "snap-xyz",
                java.nio.file.Files.createTempFile("lake-test-", ".part")))
                .isNotInstanceOf(DependencyUnavailableException.class);
    }

    @Test
    @DisplayName("a timeout or a connection cut mid-answer is the lake being unavailable")
    void transport_failures_are_unavailable() {
        assertThat(HttpLakeClient.isTransportFailure(new java.net.http.HttpConnectTimeoutException("slow")))
                .isTrue();
        assertThat(HttpLakeClient.isTransportFailure(
                new java.io.IOException("HTTP/1.1 header parser received no bytes",
                        new java.io.EOFException("EOF reached while reading")))).isTrue();
    }

    @Test
    @DisplayName("uploadToS3 PUTs raw bytes successfully when S3 responds 200")
    @SuppressWarnings("unchecked")
    void upload_to_s3_success() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        client.uploadToS3("http://garage/upload-123", "hello".getBytes(), "text/csv");

        verify(httpClient).send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class));
    }

    @Test
    @DisplayName("completeUpload completes snapshot and returns new snapshot ID")
    @SuppressWarnings("unchecked")
    void complete_upload_success() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn("""
                {
                  "id": "snapshot-abc"
                }
                """);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        String snapshotId = client.completeUpload(UUID.randomUUID(), "upload-123", "some-hash", 1024);

        assertThat(snapshotId).isEqualTo("snapshot-abc");
    }

    @Test
    @DisplayName("completeUpload waits as long as the byte upload does, since the lake hashes and copies the object before answering")
    @SuppressWarnings("unchecked")
    void complete_upload_uses_the_transfer_timeout() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn("{\"id\": \"snapshot-abc\"}");
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        client.uploadToS3("http://garage/upload-123", "hello".getBytes(), "text/csv");
        client.completeUpload(UUID.randomUUID(), "upload-123", "some-hash", 5);

        var sent = org.mockito.ArgumentCaptor.forClass(HttpRequest.class);
        verify(httpClient, times(2)).send(sent.capture(), any(HttpResponse.BodyHandler.class));
        HttpRequest upload = sent.getAllValues().get(0);
        HttpRequest complete = sent.getAllValues().get(1);
        assertThat(upload.timeout()).isPresent();
        assertThat(complete.timeout()).isEqualTo(upload.timeout());
    }

    @Test
    @DisplayName("downloadSnapshot fetches presign URL then streams bytes from S3")
    @SuppressWarnings("unchecked")
    void download_snapshot_success() throws Exception {
        // First call: presign response from the lake
        HttpResponse<String> presignResp = mock(HttpResponse.class);
        when(presignResp.statusCode()).thenReturn(200);
        when(presignResp.body()).thenReturn("""
                {"download_url":"http://garage/file.csv","content_type":"text/csv"}
                """);

        // Second call: raw bytes from S3
        HttpResponse<byte[]> s3Resp = mock(HttpResponse.class);
        when(s3Resp.statusCode()).thenReturn(200);
        when(s3Resp.body()).thenReturn("id,name\n1,Alice\n".getBytes());

        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(presignResp)
                .thenReturn(s3Resp);

        LakeClient.SnapshotBytes result = client.downloadSnapshot(UUID.randomUUID(), "snap-xyz");

        assertThat(result.contentType()).isEqualTo("text/csv");
        assertThat(new String(result.bytes())).isEqualTo("id,name\n1,Alice\n");
    }

    @Test
    @DisplayName("startImport posts to /api/imports and returns the job id on 202")
    @SuppressWarnings("unchecked")
    void start_import_success() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(202);
        when(response.body()).thenReturn("""
                {"job_id":"job-777","status":"PENDING","poll_url":"/api/jobs/job-777"}
                """);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        String jobId = client.startImport(UUID.randomUUID(), UUID.randomUUID(),
                "postgresql://u:p@host:5432/db", "SELECT * FROM \"people\"");

        assertThat(jobId).isEqualTo("job-777");
    }

    @Test
    @DisplayName("startImport throws when the lake rejects the import")
    @SuppressWarnings("unchecked")
    void start_import_failure() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(400);
        when(response.body()).thenReturn("bad request");
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        assertThatThrownBy(() -> client.startImport(UUID.randomUUID(), UUID.randomUUID(),
                "postgresql://u:p@host:5432/db", "SELECT 1"))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("Lake import start failed");
    }

    @Test
    @DisplayName("getLakeJob reads status + result from GET /api/jobs/{id}")
    @SuppressWarnings("unchecked")
    void get_lake_job_success() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn("""
                {"status":"SUCCEEDED","result":{"snapshot_id":"snap-9","row_count":3},"error_message":null}
                """);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        LakeClient.LakeJob job = client.getLakeJob(UUID.randomUUID(), "job-777");

        assertThat(job.status()).isEqualTo("SUCCEEDED");
        assertThat(job.isTerminal()).isTrue();
        assertThat(job.result().get("snapshot_id")).isEqualTo("snap-9");
        assertThat(job.errorMessage()).isNull();
    }

    @Test
    @DisplayName("getLakeJob surfaces the lake's error_message for a failed job")
    @SuppressWarnings("unchecked")
    void get_lake_job_failed() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(200);
        when(response.body()).thenReturn("""
                {"status":"FAILED","result":null,"error_message":"ConnectionError: boom"}
                """);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        LakeClient.LakeJob job = client.getLakeJob(UUID.randomUUID(), "job-777");

        assertThat(job.status()).isEqualTo("FAILED");
        assertThat(job.isTerminal()).isTrue();
        assertThat(job.result()).isEmpty();
        assertThat(job.errorMessage()).isEqualTo("ConnectionError: boom");
    }

    @Test
    @DisplayName("downloadSnapshot throws RuntimeException when lake returns non-200 on presign")
    @SuppressWarnings("unchecked")
    void download_snapshot_presign_failure() throws Exception {
        HttpResponse<String> errorResp = mock(HttpResponse.class);
        when(errorResp.statusCode()).thenReturn(404);
        when(errorResp.body()).thenReturn("Not Found");
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(errorResp);

        assertThatThrownBy(() -> client.downloadSnapshot(UUID.randomUUID(), "snap-missing"))
                .isInstanceOf(RuntimeException.class)
                .hasMessageContaining("Snapshot download failed");
    }

    @Test
    @DisplayName("downloadSnapshotTo presigns, then GETs the presigned URL into the target file")
    @SuppressWarnings("unchecked")
    void download_snapshot_to_streams() throws Exception {
        HttpResponse<String> presignResp = mock(HttpResponse.class);
        when(presignResp.statusCode()).thenReturn(200);
        when(presignResp.body()).thenReturn("""
                {"download_url":"http://garage/file.parquet","content_type":null}
                """);
        HttpResponse<java.nio.file.Path> s3Resp = mock(HttpResponse.class);
        when(s3Resp.statusCode()).thenReturn(200);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(presignResp)
                .thenReturn(s3Resp);

        String contentType = client.downloadSnapshotTo(UUID.randomUUID(), "snap-xyz",
                java.nio.file.Path.of("unused"));

        assertThat(contentType).isEqualTo("application/octet-stream");
        var sent = org.mockito.ArgumentCaptor.forClass(HttpRequest.class);
        verify(httpClient, times(2)).send(sent.capture(), any(HttpResponse.BodyHandler.class));
        assertThat(sent.getAllValues()).extracting(r -> r.uri().toString()).containsExactly(
                "http://localhost:8085/api/snapshots/snap-xyz/download", "http://garage/file.parquet");
    }

    @Test
    @DisplayName("downloadSnapshotTo fails as downloadSnapshot does when the object store refuses")
    @SuppressWarnings("unchecked")
    void download_snapshot_to_fetch_failure() throws Exception {
        HttpResponse<String> presignResp = mock(HttpResponse.class);
        when(presignResp.statusCode()).thenReturn(200);
        when(presignResp.body()).thenReturn("""
                {"download_url":"http://garage/file.parquet","content_type":"application/x-parquet"}
                """);
        HttpResponse<java.nio.file.Path> s3Resp = mock(HttpResponse.class);
        when(s3Resp.statusCode()).thenReturn(403);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(presignResp)
                .thenReturn(s3Resp);

        assertThatThrownBy(() -> client.downloadSnapshotTo(UUID.randomUUID(), "snap-xyz",
                java.nio.file.Path.of("unused")))
                .isInstanceOf(RuntimeException.class)
                .hasMessage("Snapshot download failed")
                .cause().hasMessage("S3 presigned GET failed with status 403");
    }

    @Test
    @DisplayName("lake requests carry the shared secret and the tenant; the presigned GET carries neither")
    @SuppressWarnings("unchecked")
    void lake_requests_are_authenticated_presigned_gets_are_not() throws Exception {
        HttpResponse<String> presignResp = mock(HttpResponse.class);
        when(presignResp.statusCode()).thenReturn(200);
        when(presignResp.body()).thenReturn("""
                {"download_url":"http://garage/file.csv","content_type":"text/csv"}
                """);
        HttpResponse<byte[]> s3Resp = mock(HttpResponse.class);
        when(s3Resp.statusCode()).thenReturn(200);
        when(s3Resp.body()).thenReturn(new byte[0]);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(presignResp)
                .thenReturn(s3Resp);

        UUID tenantId = UUID.randomUUID();
        client.downloadSnapshot(tenantId, "snap-xyz");

        var sent = org.mockito.ArgumentCaptor.forClass(HttpRequest.class);
        verify(httpClient, times(2)).send(sent.capture(), any(HttpResponse.BodyHandler.class));
        HttpRequest presign = sent.getAllValues().get(0);
        HttpRequest fetch = sent.getAllValues().get(1);
        assertThat(presign.headers().firstValue("Authorization")).contains("Bearer dev-secret");
        assertThat(presign.headers().firstValue("X-Tenant-Id")).contains(tenantId.toString());
        assertThat(fetch.headers().map()).doesNotContainKeys("Authorization", "X-Tenant-Id");
    }

    @Test
    @DisplayName("lake requests carry the bound correlation id and actor as X-Correlation-ID and X-Actor-Id; the presigned GET carries neither")
    @SuppressWarnings("unchecked")
    void lake_requests_carry_the_request_trace() throws Exception {
        HttpResponse<String> presignResp = mock(HttpResponse.class);
        when(presignResp.statusCode()).thenReturn(200);
        when(presignResp.body()).thenReturn("""
                {"download_url":"http://garage/file.csv","content_type":"text/csv"}
                """);
        HttpResponse<byte[]> s3Resp = mock(HttpResponse.class);
        when(s3Resp.statusCode()).thenReturn(200);
        when(s3Resp.body()).thenReturn(new byte[0]);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(presignResp)
                .thenReturn(s3Resp);

        UUID actor = UUID.randomUUID();
        MDC.put(RequestTrace.CORRELATION_ID_KEY, "corr-7");
        MDC.put(RequestTrace.ACTOR_ID_KEY, actor.toString());
        try {
            client.downloadSnapshot(UUID.randomUUID(), "snap-xyz");
        } finally {
            MDC.clear();
        }

        var sent = org.mockito.ArgumentCaptor.forClass(HttpRequest.class);
        verify(httpClient, times(2)).send(sent.capture(), any(HttpResponse.BodyHandler.class));
        HttpRequest presign = sent.getAllValues().get(0);
        HttpRequest fetch = sent.getAllValues().get(1);
        assertThat(presign.headers().firstValue("X-Correlation-ID")).contains("corr-7");
        assertThat(presign.headers().firstValue("X-Actor-Id")).contains(actor.toString());
        assertThat(fetch.headers().map()).doesNotContainKeys("X-Correlation-ID", "X-Actor-Id");
    }

    @Test
    @DisplayName("with nothing bound — a scheduled refresh — and with a malformed actor, no trace header is sent")
    @SuppressWarnings("unchecked")
    void no_trace_headers_when_unbound_or_malformed() throws Exception {
        HttpResponse<String> response = mock(HttpResponse.class);
        when(response.statusCode()).thenReturn(201);
        when(response.body()).thenReturn("""
                {"upload_id": "u", "upload_url": "http://garage/u"}
                """);
        when(httpClient.send(any(HttpRequest.class), any(HttpResponse.BodyHandler.class)))
                .thenReturn(response);

        client.initUpload(UUID.randomUUID(), UUID.randomUUID(), 1024, "text/csv");
        MDC.put(RequestTrace.ACTOR_ID_KEY, "not-a-uuid");
        try {
            client.initUpload(UUID.randomUUID(), UUID.randomUUID(), 1024, "text/csv");
        } finally {
            MDC.clear();
        }

        var sent = org.mockito.ArgumentCaptor.forClass(HttpRequest.class);
        verify(httpClient, times(2)).send(sent.capture(), any(HttpResponse.BodyHandler.class));
        for (HttpRequest request : sent.getAllValues()) {
            assertThat(request.headers().map()).doesNotContainKeys("X-Correlation-ID", "X-Actor-Id");
            assertThat(request.headers().firstValue("X-Tenant-Id")).isPresent();
        }
    }
}
