package edu.upc.dtak.aran.app.testsupport;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.LakeClient;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;

/**
 * A byte-store fake for the lake, wired into a mocked {@link LakeClient}: every upload a test
 * drives is kept under the snapshot id its completion returns, and every download hands those
 * bytes back.
 */
public final class FakeLake {

    private final Map<String, byte[]> store = new ConcurrentHashMap<>();
    /**
     * The content type each snapshot was actually uploaded with, keyed the same way — needed so
     * {@code BootstrappingOperator}'s {@code blob.contentType()} format detection sees the real
     * value (V46: a hardcoded "text/csv" here would silently force every fixture, Parquet
     * included, through the CSV bootstrap path).
     */
    private final Map<String, String> contentTypes = new ConcurrentHashMap<>();
    private volatile byte[] pendingUpload;
    private volatile String pendingContentType;

    private FakeLake() {
    }

    /** Stubs {@code lakeClient}'s upload and download calls over a fresh, empty store. */
    public static void wire(LakeClient lakeClient) {
        FakeLake lake = new FakeLake();
        when(lakeClient.initUpload(any(UUID.class), any(UUID.class), anyLong(), any()))
                .thenAnswer(inv -> {
                    lake.pendingContentType = inv.getArgument(3);
                    return new LakeClient.InitUploadResponse(
                            "upload-" + UUID.randomUUID(), "http://mock/upload", inv.getArgument(3));
                });
        doAnswer(inv -> {
            lake.pendingUpload = inv.getArgument(1);
            return null;
        }).when(lakeClient).uploadToS3(any(String.class), any(byte[].class), any(String.class));
        // A mock does not run the interface's default, so the file variant (a product build's
        // upload) is stubbed too. Read now: the caller deletes the file once the upload returns.
        doAnswer(inv -> {
            lake.pendingUpload = Files.readAllBytes(inv.getArgument(1, Path.class));
            return null;
        }).when(lakeClient).uploadToS3(any(String.class), any(Path.class), any(String.class));
        when(lakeClient.completeUpload(any(UUID.class), any(String.class), any(String.class), anyLong()))
                .thenAnswer(inv -> {
                    String snapshotId = "snap-" + UUID.randomUUID();
                    lake.store.put(snapshotId, lake.pendingUpload);
                    lake.contentTypes.put(snapshotId,
                            lake.pendingContentType != null ? lake.pendingContentType : "text/csv");
                    return snapshotId;
                });
        when(lakeClient.downloadSnapshot(any(UUID.class), any(String.class)))
                .thenAnswer(inv -> new LakeClient.SnapshotBytes(
                        lake.store.get(inv.getArgument(1, String.class)),
                        lake.contentTypes.getOrDefault(inv.getArgument(1, String.class), "text/csv")));
        doAnswer(inv -> {
            String snapshotId = inv.getArgument(1);
            Path target = inv.getArgument(2);
            byte[] bytes = lake.store.get(snapshotId);
            if (bytes == null) {
                throw new IOException("no such snapshot in the fake lake store: " + snapshotId);
            }
            Files.write(target, bytes);
            return lake.contentTypes.getOrDefault(snapshotId, "text/csv");
        }).when(lakeClient).downloadSnapshotTo(any(UUID.class), any(String.class), any(Path.class));
    }
}
