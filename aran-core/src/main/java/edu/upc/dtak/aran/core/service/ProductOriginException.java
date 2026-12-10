package edu.upc.dtak.aran.core.service;

import org.jspecify.annotations.NullMarked;

/**
 * The worksheet or tab a create names as a product's origin (W-B10) is not this project's saved
 * worksheet and tab — deleted or saved without the tab elsewhere since the browser loaded it, or
 * never one of this project's. Still a 400 (resending the same request cannot succeed), but with
 * {@link #ERROR_CODE} on the body: an origin is optional metadata, so a client that sent one from
 * a stale binding can create the product without it and say so, instead of leaving the user in a
 * dialog with no way to save.
 *
 * <p>Mapped to RFC-7807 with {@code errorCode=ORIGIN_NOT_SAVED} by {@code ApiExceptionHandler}.
 */
@NullMarked
public class ProductOriginException extends IllegalArgumentException {
    @java.io.Serial
    private static final long serialVersionUID = 1L;

    /** The stable machine-readable code carried on the RFC-7807 body. */
    public static final String ERROR_CODE = "ORIGIN_NOT_SAVED";

    public ProductOriginException(String message) {
        super(message);
    }
}
