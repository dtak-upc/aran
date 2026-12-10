package edu.upc.dtak.aran.core.domain;

import org.jspecify.annotations.NullMarked;

/**
 * Persistence <em>port</em> answering one question about the deployment as a whole: has an account
 * that belongs to an organization ever signed in?
 *
 * <p>A port of its own rather than a method on {@link UserRepository} because the question is
 * not about any one user and its only reader is the first-run signal on the unauthenticated
 * login page — a caller that must not be handed a user, a tenant or a count, only a yes or a no.
 * Keeping it narrow also keeps that guarantee in the type.
 *
 * <p>"Signed in" means "made an authenticated request": the same stamp the admin member list
 * calls <em>last seen</em> ({@link UserRepository#touchLastSeen}). The bootstrap owner exists as a
 * row before anyone has signed in, so the existence of a user is not the signal; the first stamp
 * is.
 *
 * <p>The stamp must belong to an account that <em>holds a membership</em> (C6 round 2). Any
 * account of the identity provider is stamped on its first request whether or not it belongs to
 * an organization, and a standalone realm imports an enabled {@code demo} user: counting that
 * stamp would withdraw the first-run card the moment a stranger tried a published password and
 * landed on "No organization yet", before the owner it is addressed to had ever signed in.
 */
@NullMarked
public interface SignInHistory {

    /** Whether any account holding a membership, of any tenant, has made an authenticated request. */
    boolean aMemberHasSignedIn();
}
