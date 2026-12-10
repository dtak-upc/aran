package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.core.service.ConflictException;
import java.util.UUID;
import org.jspecify.annotations.NullMarked;

/**
 * A compile of the model is already pending or running. The body carries that job's id, so a
 * client watches it instead of starting a second compile that would supersede the first one's
 * draft halfway through.
 */
@NullMarked
public class CompileAlreadyRunningException extends ConflictException {

    public static final String COMPILE_ALREADY_RUNNING = "COMPILE_ALREADY_RUNNING";

    private static final long serialVersionUID = 1L;

    private final UUID jobId;

    public CompileAlreadyRunningException(UUID jobId) {
        super(COMPILE_ALREADY_RUNNING, "A compile of this integration model is already running. "
                + "Wait for it to finish, then rebuild again if you still need to.");
        this.jobId = jobId;
    }

    public UUID jobId() {
        return jobId;
    }
}
