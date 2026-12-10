package edu.upc.dtak.aran.core.service;

import org.jspecify.annotations.NullMarked;

/**
 * The request is well formed and allowed, but conflicts with the current state of what it names:
 * a name already taken, a version that is no longer a draft, a dataset with no stored snapshot to
 * read. Mapped to <b>409</b> at the web boundary, with {@link #errorCode()} as the stable key a
 * client branches on and the message as the sentence a user reads — so the message is written
 * for that user, never for the log.
 *
 * <p>Deliberately distinct from the two exceptions it replaces at its throw sites.
 * {@link IllegalArgumentException} is a 400: the request is wrong whatever the state, and
 * resending it can never succeed. {@link IllegalStateException} stays unmapped (a generic 500) on
 * purpose, because it also means "the server reached a state it never should", which a caller
 * cannot act on. A 409 says the opposite: look at the current state, and the action may make
 * sense after a change — the reload after a promote that timed out in the browser but landed on
 * the server is the case that motivated it (UI audit J4-F11).
 */
@NullMarked
public class ConflictException extends RuntimeException {

    @java.io.Serial
    private static final long serialVersionUID = 1L;

    /** A name that must be unique in its scope is already used there. */
    public static final String NAME_TAKEN = "NAME_TAKEN";
    /** The dataset has no stored snapshot — it is read live, or its upload has not landed. */
    public static final String NO_SNAPSHOT = "NO_SNAPSHOT";
    /** The version or run is no longer a draft, typically because it was already promoted. */
    public static final String NOT_A_DRAFT = "NOT_A_DRAFT";
    /** The email already belongs to a member of the caller's own organization. */
    public static final String ALREADY_A_MEMBER = "ALREADY_A_MEMBER";
    /**
     * The email's account is a member of another organization; an account belongs to one
     * organization only (V23).
     */
    public static final String MEMBER_OF_ANOTHER_ORGANIZATION = "MEMBER_OF_ANOTHER_ORGANIZATION";
    /** The identity provider holds an account for the email that has never signed in to Aran. */
    public static final String ACCOUNT_NEVER_SIGNED_IN = "ACCOUNT_NEVER_SIGNED_IN";
    /**
     * The email's account belongs to no organization, and this one never removed it — another
     * organization did, or it signed in and was never added — so it is not this organization's
     * to re-enable (UI-OD9).
     */
    public static final String NOT_REMOVED_FROM_THIS_ORGANIZATION =
            "NOT_REMOVED_FROM_THIS_ORGANIZATION";
    /** The email's account is the realm's built-in demonstration account, whose password is published. */
    public static final String DEMONSTRATION_ACCOUNT = "DEMONSTRATION_ACCOUNT";
    /**
     * The object was saved elsewhere after the version the caller edited ({@code If-Match}): a
     * worksheet open in two browsers (W-B9). The client offers "Load theirs / Save mine as a copy".
     */
    public static final String VERSION_CONFLICT = "VERSION_CONFLICT";
    /** The dataset's data was uploaded, so it has no upstream to refresh from. */
    public static final String NO_UPSTREAM = "NO_UPSTREAM";
    /** Removing or demoting this member would leave the project without an admin. */
    public static final String LAST_PROJECT_ADMIN = "LAST_PROJECT_ADMIN";

    private final String errorCode;

    public ConflictException(String errorCode, String message) {
        super(message);
        this.errorCode = errorCode;
    }

    public String errorCode() {
        return errorCode;
    }

    /**
     * A version that is not a draft refused a promote. One sentence for the graph store's own
     * refusal and the version summary's, so the page offers no promote the store then refuses
     * in other words.
     */
    public static ConflictException notADraft(int versionNumber, String status) {
        return new ConflictException(NOT_A_DRAFT, "Schema version v" + versionNumber + " is " + status
                + ", not a draft, so there is nothing to promote — an earlier promote may already "
                + "have landed. Reload to see the current version.");
    }
}
