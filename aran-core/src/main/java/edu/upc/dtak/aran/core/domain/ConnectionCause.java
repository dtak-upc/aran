package edu.upc.dtak.aran.core.domain;

/**
 * Why a connection test failed, as the form needs it: each cause sends a person to a different
 * field. The names are wire values, so a client can place the sentence without parsing it.
 *
 * <p>A cause is named only when the failure says so with certainty. A wrong cause sends a person
 * to the wrong field, which is worse than {@link #UNKNOWN} with the source's own words.
 */
public enum ConnectionCause {
    /** The host name does not resolve from the Aran server. */
    HOST_NOT_FOUND,
    /** Aran's own outbound screen refused the address before dialing it. */
    TARGET_REFUSED,
    /** Nothing accepted the connection at that host and port. */
    CONNECTION_REFUSED,
    /** The host did not answer in time. */
    TIMED_OUT,
    /** The encrypted connection could not be set up. */
    TLS,
    /** The user name, password or token was not accepted. */
    AUTHENTICATION,
    /** The server has no database of that name. */
    DATABASE_NOT_FOUND,
    /** The database has no schema of that name. */
    SCHEMA_NOT_FOUND,
    /** The credentials were accepted but do not grant access to what the form names. */
    PERMISSION_DENIED,
    /** The address answered that what it was asked for does not exist. */
    NOT_FOUND,
    /** Something answered, but not the kind of service the repository is. */
    WRONG_PROTOCOL,
    /** The Aran server lacks what it needs to speak to this source. */
    DRIVER_UNAVAILABLE,
    /** The settings were refused before anything was dialed. */
    SETTINGS_REFUSED,
    /** The source answered with an error on its own side. */
    SOURCE_ERROR,
    /** A failure Aran cannot place; its own words are in the details. */
    UNKNOWN
}
