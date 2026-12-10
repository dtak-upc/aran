package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.core.domain.RepositoryType;
import edu.upc.dtak.aran.core.source.RepositoryKinds;
import edu.upc.dtak.aran.core.source.RepositoryKinds.CapabilitySpec;
import edu.upc.dtak.aran.core.source.RepositoryKinds.Field;
import edu.upc.dtak.aran.core.source.RepositoryKinds.Maturity;
import edu.upc.dtak.aran.core.source.SingerTapCatalog;
import java.util.Arrays;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * Publishes the repository kinds this build knows — and, since UI Tier C3, what each can do, how
 * mature it is and which settings it takes ({@link RepositoryKinds}, audit J2-F18): the schema the
 * connector gallery is drawn from.
 *
 * <p>The {@code connectorAvailable} flag this once carried went with the three connector-less kinds
 * (D1, V44): every kind ingests. What is published instead is the finer truth a person picks a kind
 * by — "upload files only" for object storage, "untested" for its GCS and Azure providers, "no taps
 * configured" for Singer — rather than a sentence in the form that nothing checks.
 *
 * <p>Deliberately not returning display labels. Naming a kind in a picker is presentation and
 * stays in the frontend.
 */
@Tag(name = "Repositories")
@RestController
@NullMarked
@RequestMapping("/api/repository-types")
public class RepositoryTypeController {

    /** Why a kind cannot be picked on this instance. */
    public static final String NO_TAPS_CONFIGURED = "NO_TAPS_CONFIGURED";

    private final SingerTapCatalog taps;

    public RepositoryTypeController(SingerTapCatalog taps) {
        this.taps = taps;
    }

    /**
     * Every repository kind, in enum order.
     *
     * <p>Authenticated like the rest of {@code /api/**}. The kind schema is a property of the build;
     * {@code available} is the one per-instance fact (the operator's tap configuration), and names
     * nothing about any tenant.
     */
    @Operation(operationId = "listRepositoryTypes")
    @GetMapping
    public List<RepositoryTypeResponse> listRepositoryTypes() {
        return Arrays.stream(RepositoryType.values())
                .map(t -> RepositoryTypeResponse.of(RepositoryKinds.of(t), unavailableReason(t)))
                .toList();
    }

    private @Nullable String unavailableReason(RepositoryType type) {
        return type == RepositoryType.SINGER_TAP && !taps.isEnabled() ? NO_TAPS_CONFIGURED : null;
    }

    /**
     * @param type              the {@link RepositoryType} constant name, as used everywhere else on
     *                          the wire
     * @param available         false when this instance cannot register the kind at all
     * @param unavailableReason why, as a code ({@link #NO_TAPS_CONFIGURED}); null when available
     * @param fields            the repository request's own fields, beyond {@code name} and
     *                          {@code description}, that the kind takes
     */
    public record RepositoryTypeResponse(
            String type,
            Maturity maturity,
            boolean available,
            @Nullable String unavailableReason,
            List<CapabilitySpec> capabilities,
            List<Field> fields) {

        static RepositoryTypeResponse of(RepositoryKinds.Spec spec, @Nullable String unavailableReason) {
            return new RepositoryTypeResponse(spec.type().name(), spec.maturity(), unavailableReason == null,
                    unavailableReason, spec.capabilities(), spec.fields());
        }
    }
}
