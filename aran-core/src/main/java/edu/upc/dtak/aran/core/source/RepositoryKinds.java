package edu.upc.dtak.aran.core.source;

import edu.upc.dtak.aran.core.domain.RepositoryType;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * What each repository kind can do in this build, how mature it is, and which settings it takes —
 * the published kind schema a connector gallery is drawn from (audit J2-F18, D1's "published
 * field schema").
 *
 * <p>The registration form used to say what a kind could do in hand-written strings: an Azure
 * container was offered, its test passed on any HTTP answer, and only then did the user find that
 * nothing but file upload was possible. Now the claims live here, next to the code they describe,
 * one exhaustive {@code switch} over {@link RepositoryType} — a new kind does not compile until it
 * says what it does. Display names stay in the frontend: naming a kind is presentation.
 *
 * <p>Every claim is checked against the build, and the honest limits are the maturity:
 * <ul>
 *   <li>Object storage is {@link Maturity#CONNECT_ONLY} (UI-OD13): no production path enrols a
 *       bucket's objects as datasets (V35); its test is an HTTP probe that proves reachability,
 *       not credentials. Its GCS and Azure providers were never exercised by any test.</li>
 *   <li>Iceberg REST is {@link Maturity#PREVIEW}: watched against the reference REST fixture over a
 *       {@code file://} warehouse only (V53), never a production catalog.</li>
 *   <li>Singer taps are {@link Maturity#PREVIEW}: no published tap has ever run (V14), and the
 *       kind is off until the operator configures one.</li>
 * </ul>
 */
@NullMarked
public final class RepositoryKinds {

    private RepositoryKinds() {}

    /** How far a kind (or one of its choices) has been proven. */
    public enum Maturity {
        /** Exercised end to end, live or by the Docker-backed suites. */
        SUPPORTED,
        /** Works where it was tested, which is narrower than where it will be used. */
        PREVIEW,
        /** Registers and answers a connection test; datasets in it come from uploaded files. */
        CONNECT_ONLY,
        /** Offered because the protocol is the same, but no test has ever reached it. */
        UNTESTED
    }

    /** One thing a person can do with a repository of the kind. */
    public enum Capability {
        /** Probe the source with the stored settings. */
        TEST_CONNECTION,
        /** List the tables or streams a dataset can be registered from (the schema browser). */
        BROWSE,
        /** Copy a table or stream into the lake as a dataset's snapshot. */
        IMPORT,
        /** Register a table that every query reads where it lives, with no copy. */
        READ_LIVE,
        /** Upload a file as a dataset — every kind holds uploads, but a federated database. */
        UPLOAD_FILES,
        /** Re-copy an imported dataset from its upstream, on request or on a schedule. */
        REFRESH
    }

    /** When a capability is there. */
    public enum Condition {
        ALWAYS,
        /** Depends on the database engine: {@code GET /api/relational-engines} says per engine. */
        ENGINE,
        /** Only for a repository registered with federation on, over an engine that supports it. */
        FEDERATION_ENABLED,
        /**
         * Only for a repository registered with federation off. On a federated relational
         * repository {@link SourceAccess#resolve} answers FEDERATED for every dataset whatever its
         * copy, so a file uploaded there would be read live from a table named after its identifier
         * — one that usually does not exist.
         */
        FEDERATION_DISABLED
    }

    public enum FieldType { TEXT, NUMBER, SECRET, BOOLEAN, CHOICE, URL, MAP }

    public record CapabilitySpec(Capability capability, Condition condition) {}

    /** One allowed value of a {@link FieldType#CHOICE} field, with how far it has been proven. */
    public record Choice(String value, Maturity maturity) {}

    /**
     * One setting the kind takes, by its key on the wire (the repository request's own field).
     *
     * @param choices     the allowed values when they are a constant of the build; empty otherwise
     * @param choicesFrom the route that lists them when they are not ({@code /api/relational-engines},
     *                    {@code /api/singer-taps}); null when {@code choices} is the list
     */
    public record Field(String key, FieldType type, boolean required, List<Choice> choices,
                        @Nullable String choicesFrom) {
        static Field text(String key, boolean required) {
            return new Field(key, FieldType.TEXT, required, List.of(), null);
        }

        static Field of(String key, FieldType type, boolean required) {
            return new Field(key, type, required, List.of(), null);
        }
    }

    public record Spec(RepositoryType type, Maturity maturity, List<CapabilitySpec> capabilities,
                       List<Field> fields) {
    }

    /** The object-store providers both object storage and an Iceberg catalog's data plane take. */
    static final List<Choice> STORE_PROVIDERS = List.of(
            // S3 and MinIO-style endpoints are what the Testcontainers suite reaches (Garage).
            new Choice("S3", Maturity.SUPPORTED),
            new Choice("MINIO", Maturity.SUPPORTED),
            new Choice("GCS", Maturity.UNTESTED),
            new Choice("AZURE", Maturity.UNTESTED));

    private static CapabilitySpec always(Capability capability) {
        return new CapabilitySpec(capability, Condition.ALWAYS);
    }

    /** The kind's spec. Exhaustive: a new {@link RepositoryType} does not compile without one. */
    public static Spec of(RepositoryType type) {
        return switch (type) {
            case RELATIONAL_DB -> new Spec(type, Maturity.SUPPORTED,
                    List.of(always(Capability.TEST_CONNECTION), always(Capability.BROWSE),
                            new CapabilitySpec(Capability.IMPORT, Condition.ENGINE),
                            new CapabilitySpec(Capability.READ_LIVE, Condition.FEDERATION_ENABLED),
                            new CapabilitySpec(Capability.UPLOAD_FILES, Condition.FEDERATION_DISABLED),
                            new CapabilitySpec(Capability.REFRESH, Condition.ENGINE)),
                    List.of(new Field("engine", FieldType.CHOICE, true, List.of(), "/api/relational-engines"),
                            Field.text("host", true),
                            Field.of("port", FieldType.NUMBER, true),
                            Field.text("database", true),
                            Field.text("schema", false),
                            Field.text("username", false),
                            Field.of("password", FieldType.SECRET, false),
                            Field.of("federated", FieldType.BOOLEAN, false)));
            case FILE_SYSTEM -> new Spec(type, Maturity.SUPPORTED,
                    List.of(always(Capability.UPLOAD_FILES)),
                    List.of());
            case OBJECT_STORAGE -> new Spec(type, Maturity.CONNECT_ONLY,
                    List.of(always(Capability.TEST_CONNECTION), always(Capability.UPLOAD_FILES)),
                    List.of(new Field("provider", FieldType.CHOICE, true, STORE_PROVIDERS, null),
                            Field.of("endpoint", FieldType.URL, false),
                            Field.text("bucketName", true),
                            Field.text("accessKey", false),
                            Field.of("secretKey", FieldType.SECRET, false),
                            Field.text("region", false)));
            case SINGER_TAP -> new Spec(type, Maturity.PREVIEW,
                    List.of(always(Capability.TEST_CONNECTION), always(Capability.BROWSE),
                            always(Capability.IMPORT), always(Capability.UPLOAD_FILES),
                            always(Capability.REFRESH)),
                    List.of(new Field("tapId", FieldType.CHOICE, true, List.of(), "/api/singer-taps"),
                            Field.of("config", FieldType.MAP, false)));
            case ICEBERG_REST -> new Spec(type, Maturity.PREVIEW,
                    List.of(always(Capability.TEST_CONNECTION), always(Capability.BROWSE),
                            always(Capability.IMPORT), always(Capability.READ_LIVE),
                            always(Capability.UPLOAD_FILES), always(Capability.REFRESH)),
                    List.of(Field.of("catalogUri", FieldType.URL, true),
                            Field.text("warehouse", false),
                            Field.of("token", FieldType.SECRET, false),
                            new Field("provider", FieldType.CHOICE, false, STORE_PROVIDERS, null),
                            Field.of("endpoint", FieldType.URL, false),
                            Field.text("accessKey", false),
                            Field.of("secretKey", FieldType.SECRET, false),
                            Field.text("region", false)));
        };
    }
}
