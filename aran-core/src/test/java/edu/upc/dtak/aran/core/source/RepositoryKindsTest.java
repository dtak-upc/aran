package edu.upc.dtak.aran.core.source;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.domain.RepositoryType;
import edu.upc.dtak.aran.core.source.RepositoryKinds.Capability;
import edu.upc.dtak.aran.core.source.RepositoryKinds.Condition;
import java.util.Arrays;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The published kind schema's claim about file upload, checked against the build it describes
 * (C3 review 3): a capability that says "always" while the resolver contradicts it is exactly the
 * sentence nothing checks that {@link RepositoryKinds} exists to replace.
 */
@DisplayName("RepositoryKinds — which kinds take an uploaded file, and when")
class RepositoryKindsTest {

    private static RelationalDatabaseRepository postgres(boolean federated) {
        return new RelationalDatabaseRepository(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "shop", "",
                "POSTGRESQL", "localhost", 5432, "shop", "u", "p", "public", federated);
    }

    private static Condition uploadCondition(RepositoryType type) {
        return RepositoryKinds.of(type).capabilities().stream()
                .filter(c -> c.capability() == Capability.UPLOAD_FILES)
                .map(RepositoryKinds.CapabilitySpec::condition)
                .findFirst().orElseThrow();
    }

    @Test
    @DisplayName("a relational database takes an uploaded file only with federation off; every other kind always does")
    void uploadIsConditionalOnlyForRelational() {
        assertThat(uploadCondition(RepositoryType.RELATIONAL_DB)).isEqualTo(Condition.FEDERATION_DISABLED);
        Arrays.stream(RepositoryType.values()).filter(t -> t != RepositoryType.RELATIONAL_DB)
                .forEach(t -> assertThat(uploadCondition(t)).as("%s upload", t).isEqualTo(Condition.ALWAYS));
    }

    @Test
    @DisplayName("the condition is what the resolver does: a file in a federated database is read live from a table of its name, in an ordinary one from its copy")
    void theConditionMatchesWhatTheResolverDoes() {
        // An uploaded file has a lake copy and an identifier. Federation on: every read goes to the
        // source, to a table named "my_export" that usually does not exist (the C3 review's scenario).
        assertThat(SourceAccess.resolve(postgres(true), "my_export", true)).isEqualTo(AccessMode.FEDERATED);
        // Federation off: the copy is what is read, which is what uploading is for.
        assertThat(SourceAccess.resolve(postgres(false), "my_export", true)).isEqualTo(AccessMode.MATERIALIZED);
    }
}
