package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyCollection;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.DataProduct;
import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DataProductStatus;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.ModelConstraint;
import edu.upc.dtak.aran.core.domain.ProductAccessMode;
import edu.upc.dtak.aran.core.service.ProductLineageService.ProductReference;
import edu.upc.dtak.aran.core.service.PromoteImpactService.Effect;
import edu.upc.dtak.aran.core.service.PromoteImpactService.PromoteImpact;
import edu.upc.dtak.aran.core.service.SchemaDiffService.ChangedClass;
import edu.upc.dtak.aran.core.service.SchemaDiffService.SchemaDiff;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("What a promote takes with it, for the draft's own project")
class PromoteImpactServiceTest {

    private static final UUID TENANT_ID = UUID.randomUUID();
    private static final TenantContext TENANT = new TenantContext(TENANT_ID.toString());
    private static final UUID PROJECT = UUID.randomUUID();
    private static final String PAPER = "http://aran/int/Paper";
    private static final String AUTHOR = "http://aran/int/Author";
    private static final String VENUE = "http://aran/int/Venue";

    private final GraphVersionPort versions = mock(GraphVersionPort.class);
    private final SchemaDiffService diffs = mock(SchemaDiffService.class);
    private final DataProductRepository products = mock(DataProductRepository.class);
    private final ProductLineageService lineage = mock(ProductLineageService.class);
    private final IntegrationModelRepository models = mock(IntegrationModelRepository.class);
    private final IntegrationModelService modelService = mock(IntegrationModelService.class);
    private final PromoteImpactService service =
            new PromoteImpactService(versions, diffs, products, lineage, models, modelService);

    private final GraphVersion active = version(3, "ACTIVE");
    private final GraphVersion draft = version(4, "DRAFT");

    private static GraphVersion version(int number, String status) {
        return new GraphVersion(UUID.randomUUID(), TENANT_ID, PROJECT, number, status, Instant.now(), null, null, null);
    }

    private DataProduct product(String name, ProductAccessMode mode, DataProductStatus status) {
        return new DataProduct(UUID.randomUUID(), TENANT_ID, PROJECT, name, null, "SELECT * FROM X",
                active.id(), mode, status, null, null, null, null, null, null, Instant.now());
    }

    private static ProductReference reads(DataProduct p, String... classIris) {
        return new ProductReference(p.id(), true, null, List.of(classIris), List.of());
    }

    private static ModelConstraint rule(String classIri, String expression, boolean enforced) {
        return new ModelConstraint(UUID.randomUUID(), TENANT_ID, UUID.randomUUID(), classIri, expression,
                enforced, Instant.now(), ModelConstraint.MANUAL);
    }

    private void promoteRemovesVenueAndChangesAuthor() {
        when(versions.findCurrentActive(any(), eq(PROJECT))).thenReturn(Optional.of(active));
        when(diffs.diff(any(), eq(active.id()), eq(draft.id()))).thenReturn(new SchemaDiff(List.of(),
                List.of(VENUE), List.of(new ChangedClass(AUTHOR, List.of("http://aran/int/orcid"), List.of(), false))));
        when(modelService.promoteRefusal(any(), eq(draft))).thenReturn(Optional.empty());
    }

    @Test
    @DisplayName("each kind of impact: a virtual product stops working, a materialized one's refresh fails, "
            + "a reader of a changed class is named, ready materialized products turn stale, a rule on a removed class is listed")
    void everyKindOfImpact() {
        promoteRemovesVenueAndChangesAuthor();
        DataProduct venues = product("venues", ProductAccessMode.VIRTUAL, DataProductStatus.READY);
        DataProduct venueCopy = product("venue_copy", ProductAccessMode.MATERIALIZED, DataProductStatus.READY);
        DataProduct authors = product("authors", ProductAccessMode.VIRTUAL, DataProductStatus.READY);
        DataProduct papers = product("papers", ProductAccessMode.MATERIALIZED, DataProductStatus.READY);
        DataProduct untouched = product("untouched", ProductAccessMode.VIRTUAL, DataProductStatus.READY);
        when(products.findByProject(any(), eq(PROJECT))).thenReturn(List.of(venues, venueCopy, authors, papers, untouched));
        when(lineage.references(any(), anyCollection())).thenReturn(List.of(
                reads(venues, VENUE, PAPER), reads(venueCopy, VENUE), reads(authors, AUTHOR),
                reads(papers, PAPER), reads(untouched, PAPER)));
        when(models.findEnforcedConstraints(any(), eq(PROJECT))).thenReturn(List.of(
                rule(VENUE, "\"city\" IS NOT NULL", true), rule(PAPER, "\"year\" > 1900", true)));

        PromoteImpact impact = service.impact(TENANT, draft);

        assertThat(impact.versionNumber()).isEqualTo(4);
        assertThat(impact.activeVersionNumber()).isEqualTo(3);
        assertThat(impact.canPromote()).isTrue();
        assertThat(impact.products()).extracting(p -> p.name() + " " + p.effect() + " stale=" + p.turnsStale() + " " + p.classIris())
                .containsExactly(
                        "venues STOPS_WORKING stale=false [" + VENUE + "]",
                        "venue_copy REFRESH_FAILS stale=true [" + VENUE + "]",
                        "authors READS_CHANGED_CLASS stale=false [" + AUTHOR + "]",
                        "papers null stale=true []");
        assertThat(impact.rules()).singleElement().satisfies(r -> {
            assertThat(r.classIri()).isEqualTo(VENUE);
            assertThat(r.expression()).isEqualTo("\"city\" IS NOT NULL");
        });
    }

    @Test
    @DisplayName("a draft that removes and changes nothing anything reads lists nothing, and asks the engine nothing")
    void nothingToList() {
        when(versions.findCurrentActive(any(), eq(PROJECT))).thenReturn(Optional.of(active));
        when(diffs.diff(any(), eq(active.id()), eq(draft.id()))).thenReturn(new SchemaDiff(List.of(PAPER), List.of(), List.of()));
        when(modelService.promoteRefusal(any(), eq(draft))).thenReturn(Optional.empty());
        when(products.findByProject(any(), eq(PROJECT))).thenReturn(List.of(
                product("live", ProductAccessMode.VIRTUAL, DataProductStatus.READY)));

        PromoteImpact impact = service.impact(TENANT, draft);

        assertThat(impact.products()).isEmpty();
        assertThat(impact.rules()).isEmpty();
        verify(lineage, never()).references(any(), anyCollection());
    }

    @Test
    @DisplayName("a first promote replaces nothing: no active version, nothing removed or changed")
    void aFirstPromote() {
        when(versions.findCurrentActive(any(), eq(PROJECT))).thenReturn(Optional.empty());
        when(modelService.promoteRefusal(any(), eq(draft))).thenReturn(Optional.empty());
        when(products.findByProject(any(), eq(PROJECT))).thenReturn(List.of());

        PromoteImpact impact = service.impact(TENANT, draft);

        assertThat(impact.activeVersionNumber()).isNull();
        assertThat(impact.products()).isEmpty();
        verify(diffs, never()).diff(any(), any(UUID.class), any(UUID.class));
    }

    @Test
    @DisplayName("a superseded draft carries the promote's own refusal")
    void aRefusedDraft() {
        promoteRemovesVenueAndChangesAuthor();
        when(modelService.promoteRefusal(any(), eq(draft))).thenReturn(Optional.of(new PromoteConflictException(
                PromoteConflictException.DRAFT_SUPERSEDED, "This draft was superseded by a newer compile.")));
        when(products.findByProject(any(), eq(PROJECT))).thenReturn(List.of());

        PromoteImpact impact = service.impact(TENANT, draft);

        assertThat(impact.canPromote()).isFalse();
        assertThat(impact.promoteRefusal()).isEqualTo("This draft was superseded by a newer compile.");
    }

    @Test
    @DisplayName("only the draft's project is read: its products and its rules, never another project's")
    void onlyThisProject() {
        promoteRemovesVenueAndChangesAuthor();
        when(products.findByProject(any(), eq(PROJECT))).thenReturn(List.of());

        service.impact(TENANT, draft);

        verify(products).findByProject(TENANT, PROJECT);
        verify(products, never()).findByProject(any(), org.mockito.ArgumentMatchers.argThat(p -> !PROJECT.equals(p)));
        verify(models, never()).findEnforcedConstraints(any(), org.mockito.ArgumentMatchers.argThat(p -> !PROJECT.equals(p)));
    }
}
