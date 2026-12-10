package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.LakeClient;
import edu.upc.dtak.aran.core.util.Sha256;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * The one sequence that puts bytes in the lake: open an upload, send the bytes, then complete it
 * with their SHA-256 — hashed after the send, as every copy of this sequence did.
 *
 * <p>The licence ceiling and the usage record stay with each caller, because they bracket
 * different windows: an uploaded file is checked before a byte is sent, an extract only once the
 * parquet it produced has a size, and a product build records its own usage kind. A static helper
 * rather than a default method on {@link LakeClient}, which a Mockito mock would not run.
 */
@NullMarked
final class LakeUploads {

    /**
     * What every materialize mechanism and every product build uploads. The lake's native import
     * writes parquet and so does every extract, which is why a filename hint (F14) can be a
     * constant rather than something each branch decides.
     */
    static final String PARQUET_CONTENT_TYPE = "application/vnd.apache.parquet";

    private LakeUploads() {
    }

    /** Upload {@code bytes} for {@code ownerId} (a dataset or a product) and return the new snapshot id. */
    static String upload(LakeClient lake, UUID tenantId, UUID ownerId, byte[] bytes, String contentType) {
        LakeClient.InitUploadResponse init = lake.initUpload(tenantId, ownerId, bytes.length, contentType);
        lake.uploadToS3(init.uploadUrl(), bytes, contentType);
        return lake.completeUpload(tenantId, init.uploadId(), Sha256.hex(bytes), bytes.length);
    }

    /**
     * As {@link #upload(LakeClient, UUID, UUID, byte[], String)}, streaming {@code file} from disk
     * and hashing it in blocks, so its size is bounded by the disk rather than by the heap.
     */
    static String upload(LakeClient lake, UUID tenantId, UUID ownerId, Path file, String contentType) {
        long size;
        try {
            size = Files.size(file);
        } catch (IOException e) {
            throw new UncheckedIOException("Could not read " + file + " for upload", e);
        }
        LakeClient.InitUploadResponse init = lake.initUpload(tenantId, ownerId, size, contentType);
        lake.uploadToS3(init.uploadUrl(), file, contentType);
        return lake.completeUpload(tenantId, init.uploadId(), Sha256.hex(file), size);
    }
}
