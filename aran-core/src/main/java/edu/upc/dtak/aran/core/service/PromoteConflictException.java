package edu.upc.dtak.aran.core.service;

import org.jspecify.annotations.NullMarked;

/** A promote refused because the state of the run it names makes it unsafe. */
@NullMarked
public class PromoteConflictException extends ConflictException {

    /** J4-F2: a newer compile of the same model retired this draft; its mappings are PENDING again. */
    public static final String DRAFT_SUPERSEDED = "DRAFT_SUPERSEDED";

    private static final long serialVersionUID = 1L;

    public PromoteConflictException(String errorCode, String message) {
        super(errorCode, message);
    }
}
