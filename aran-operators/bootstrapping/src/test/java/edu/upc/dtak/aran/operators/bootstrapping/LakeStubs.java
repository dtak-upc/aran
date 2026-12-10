package edu.upc.dtak.aran.operators.bootstrapping;

import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.lenient;

import edu.upc.dtak.aran.core.domain.LakeClient;
import java.nio.file.Files;
import java.nio.file.Path;

/** A mocked lake that serves snapshots the way bootstrap must read them: streamed to a file. */
final class LakeStubs {

    private LakeStubs() {
    }

    /**
     * {@code lake} serves {@code snapshotId} only by writing {@code bytes} to the target file. The
     * byte-array download throws, so a bootstrap that still held the whole snapshot in the heap
     * fails. Lenient: a test that never reaches the download is not wrong for that.
     */
    static void servesOnlyAsAFile(LakeClient lake, String snapshotId, byte[] bytes, String contentType) {
        // doThrow/doAnswer, not when(): a second call would otherwise invoke the throwing stub.
        lenient().doThrow(new AssertionError("bootstrap must not hold the snapshot as an array"))
                .when(lake).downloadSnapshot(any(), any());
        lenient().doAnswer(call -> {
            Files.write(call.getArgument(2, Path.class), bytes);
            return contentType;
        }).when(lake).downloadSnapshotTo(any(), eq(snapshotId), any(Path.class));
    }
}
