package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.annotation.JsonSubTypes;
import edu.upc.dtak.aran.app.web.RepositoryTypeController.RepositoryTypeResponse;
import edu.upc.dtak.aran.app.web.dto.DataRepositoryDtos;
import edu.upc.dtak.aran.core.domain.RepositoryType;
import edu.upc.dtak.aran.core.source.RepositoryKinds;
import edu.upc.dtak.aran.core.source.RepositoryKinds.Capability;
import edu.upc.dtak.aran.core.source.RepositoryKinds.Field;
import edu.upc.dtak.aran.core.source.RepositoryKinds.Maturity;
import edu.upc.dtak.aran.core.source.SingerTapCatalog;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import java.lang.reflect.RecordComponent;
import java.util.Arrays;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.stream.Collectors;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.EnumSource;

/**
 * Unit tests for {@link RepositoryTypeController} — the published kind schema (J2-F18).
 *
 * <p>The schema is a claim about the wire, so its one structural risk is drift from the request
 * DTOs it describes: a gallery promising a field the API does not take, or a required one it
 * forgets. The contract tests below read the DTOs themselves.
 */
class RepositoryTypeControllerTest {

    private final RepositoryTypeController controller = new RepositoryTypeController(SingerTapCatalog.empty());

    private RepositoryTypeResponse kind(RepositoryTypeController c, RepositoryType type) {
        return c.listRepositoryTypes().stream().filter(r -> r.type().equals(type.name())).findFirst().orElseThrow();
    }

    @Test
    @DisplayName("every RepositoryType is published by its constant name, in enum order")
    void mirrors_the_enum_exactly() {
        assertThat(controller.listRepositoryTypes())
                .extracting(RepositoryTypeResponse::type)
                .containsExactly(Arrays.stream(RepositoryType.values())
                        .map(RepositoryType::name)
                        .toArray(String[]::new));
    }

    @Test
    @DisplayName("the response carries facts, never a display label — naming a kind is the frontend's")
    void publishes_no_display_label() {
        assertThat(RepositoryTypeResponse.class.getRecordComponents())
                .extracting(RecordComponent::getName)
                .containsExactly("type", "maturity", "available", "unavailableReason", "capabilities", "fields")
                .doesNotContain("label", "displayName");
    }

    @Test
    @DisplayName("object storage is connect only — test and upload, no browse, import or live read (UI-OD13, V35)")
    void objectStorageIsConnectOnly() {
        RepositoryTypeResponse objectStorage = kind(controller, RepositoryType.OBJECT_STORAGE);
        assertThat(objectStorage.maturity()).isEqualTo(Maturity.CONNECT_ONLY);
        assertThat(objectStorage.capabilities()).extracting(RepositoryKinds.CapabilitySpec::capability)
                .containsExactlyInAnyOrder(Capability.TEST_CONNECTION, Capability.UPLOAD_FILES);
        assertThat(objectStorage.fields()).filteredOn(f -> f.key().equals("provider")).singleElement()
                .satisfies(f -> assertThat(f.choices()).extracting(c -> c.value() + ":" + c.maturity())
                        .contains("GCS:UNTESTED", "AZURE:UNTESTED", "S3:SUPPORTED"));
    }

    @Test
    @DisplayName("a relational database publishes file upload as available only with federation off (C3 review 3)")
    void relationalUploadIsConditionalOnFederation() {
        RepositoryTypeResponse relational = kind(controller, RepositoryType.RELATIONAL_DB);
        assertThat(relational.capabilities()).filteredOn(c -> c.capability() == Capability.UPLOAD_FILES)
                .singleElement().satisfies(c -> assertThat(c.condition())
                        .isEqualTo(RepositoryKinds.Condition.FEDERATION_DISABLED));
        // Its other capabilities are untouched: read-live is the federation-on counterpart.
        assertThat(relational.capabilities()).filteredOn(c -> c.capability() == Capability.READ_LIVE)
                .singleElement().satisfies(c -> assertThat(c.condition())
                        .isEqualTo(RepositoryKinds.Condition.FEDERATION_ENABLED));
    }

    @Test
    @DisplayName("a file system takes no settings and only holds uploads")
    void fileSystemIsUploadOnly() {
        RepositoryTypeResponse fs = kind(controller, RepositoryType.FILE_SYSTEM);
        assertThat(fs.fields()).isEmpty();
        assertThat(fs.capabilities()).extracting(RepositoryKinds.CapabilitySpec::capability)
                .containsExactly(Capability.UPLOAD_FILES);
    }

    @Test
    @DisplayName("with no taps configured, Singer is published unavailable with its reason (J2-F32)")
    void singerIsUnavailableWithoutTaps() {
        RepositoryTypeResponse singer = kind(controller, RepositoryType.SINGER_TAP);
        assertThat(singer.available()).isFalse();
        assertThat(singer.unavailableReason()).isEqualTo(RepositoryTypeController.NO_TAPS_CONFIGURED);

        RepositoryTypeController withTaps = new RepositoryTypeController(new SingerTapCatalog(List.of(
                new SingerTapCatalog.Tap("csv", "CSV", List.of("/usr/bin/tap-csv"), Set.of(), Set.of()))));
        assertThat(kind(withTaps, RepositoryType.SINGER_TAP).available()).isTrue();
        assertThat(kind(withTaps, RepositoryType.SINGER_TAP).unavailableReason()).isNull();
    }

    @Test
    @DisplayName("every other kind is available on any instance")
    void theRestAreAvailable() {
        assertThat(controller.listRepositoryTypes())
                .filteredOn(r -> !r.type().equals(RepositoryType.SINGER_TAP.name()))
                .allSatisfy(r -> assertThat(r.available()).isTrue());
    }

    /** The request DTO each kind is posted as, read off the polymorphic annotation the API uses. */
    private static Map<String, Class<?>> requestTypes() {
        JsonSubTypes subTypes = DataRepositoryDtos.DataRepositoryRequest.class.getAnnotation(JsonSubTypes.class);
        return Arrays.stream(subTypes.value()).collect(Collectors.toMap(JsonSubTypes.Type::name, JsonSubTypes.Type::value));
    }

    @ParameterizedTest
    @EnumSource(RepositoryType.class)
    @DisplayName("a kind's published fields are exactly its request DTO's fields beyond name and description")
    void fieldsMatchTheRequestDto(RepositoryType type) {
        Class<?> dto = requestTypes().get(type.name());
        Set<String> dtoFields = Arrays.stream(dto.getRecordComponents()).map(RecordComponent::getName)
                .filter(n -> !n.equals("name") && !n.equals("description"))
                .collect(Collectors.toSet());

        assertThat(RepositoryKinds.of(type).fields()).extracting(Field::key)
                .containsExactlyInAnyOrderElementsOf(dtoFields);
    }

    @ParameterizedTest
    @EnumSource(RepositoryType.class)
    @DisplayName("a field is published required exactly when the request DTO refuses it missing")
    void requiredMatchesTheDto(RepositoryType type) {
        Class<?> dto = requestTypes().get(type.name());
        // Read off the generated field: a constraint annotation lands there (and on the accessor and
        // constructor parameter), not on the record component, which it does not target.
        Map<String, Boolean> requiredOnTheWire = Arrays.stream(dto.getRecordComponents())
                .collect(Collectors.toMap(RecordComponent::getName, c -> {
                    java.lang.reflect.Field field;
                    try {
                        field = dto.getDeclaredField(c.getName());
                    } catch (NoSuchFieldException e) {
                        throw new AssertionError(e);
                    }
                    return field.isAnnotationPresent(NotBlank.class) || field.isAnnotationPresent(NotNull.class);
                }));

        assertThat(RepositoryKinds.of(type).fields())
                .allSatisfy(f -> assertThat(f.required())
                        .as("%s.%s required", type, f.key())
                        .isEqualTo(requiredOnTheWire.get(f.key())));
    }
}
