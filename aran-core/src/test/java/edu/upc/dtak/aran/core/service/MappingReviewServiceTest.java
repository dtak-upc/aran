package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.mock;

import com.fasterxml.jackson.databind.ObjectMapper;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.IntegrationModel;
import edu.upc.dtak.aran.core.domain.MappingApplicationState;
import edu.upc.dtak.aran.core.domain.MappingKinds;
import edu.upc.dtak.aran.core.domain.ModelMapping;
import edu.upc.dtak.aran.core.domain.ModelSource;
import edu.upc.dtak.aran.core.fake.FakeGraphStore;
import edu.upc.dtak.aran.core.fake.InMemoryIntegrationModelRepository;
import edu.upc.dtak.aran.core.operator.OperatorOrchestrator;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.List;
import java.util.UUID;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The review queue's decisions (UI audit J3-F15, J4-F26): a suggestion is accepted under the label
 * the reviewer settled on, rejected with a reason kept on the row, and join-discovery candidates
 * are kept as SUGGESTED rows so the review stage holds them after the modal closes — with the same
 * refusals an add would meet, so accepting from the queue cannot smuggle in what an add refuses.
 */
@DisplayName("Reviewing the suggestion queue (J3-F15, J4-F26)")
class MappingReviewServiceTest {

    private static final String SRC = "http://www.essi.upc.edu/DTIM/NextiaDI/source/";

    private final TenantContext tenant = new TenantContext(UUID.randomUUID().toString());
    private final UUID projectId = UUID.randomUUID();
    private final UUID actor = UUID.randomUUID();
    private final InMemoryIntegrationModelRepository repo = new InMemoryIntegrationModelRepository();
    private final FakeGraphStore graphStore = new FakeGraphStore();
    private final IntegrationModelService service = new IntegrationModelService(repo, graphStore,
            new OperatorOrchestrator(List.of()), new ObjectMapper(), mock(DatasetRepository.class),
            mock(DataProductService.class));

    private final UUID a = UUID.randomUUID();
    private final UUID b = UUID.randomUUID();
    private final String acm = SRC + a + "/acm";
    private final String researchers = SRC + b + "/researchers";

    private void enrolWithGraph(UUID datasetId, String cls, String... props) {
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        repo.addSource(tenant, new ModelSource(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), datasetId, cls, null, null, null, false));
        Model g = ModelFactory.createDefaultModel();
        Resource c = g.createResource(cls);
        c.addProperty(RDF.type, RDFS.Class);
        for (String prop : props) {
            Resource p = g.createResource(prop);
            p.addProperty(RDF.type, RDF.Property);
            p.addProperty(RDFS.domain, c);
        }
        graphStore.stageGraph(tenant, "urn:aran:source:" + datasetId, g);
    }

    private ModelMapping suggested(String kind, String source, String target, String label) {
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        return repo.addMapping(tenant, new ModelMapping(UUID.randomUUID(), UUID.fromString(tenant.value()),
                model.id(), kind, source, target, label, ModelMapping.SUGGESTED, "{\"score\":0.4}", null, null,
                Instant.now()));
    }

    private ModelMapping row(ModelMapping m) {
        return service.getBundle(tenant, projectId).mappings().stream()
                .filter(x -> x.id().equals(m.id())).findFirst().orElseThrow();
    }

    @Test
    @DisplayName("a suggestion accepted under a new label keeps that label and enters the compile queue")
    void acceptUnderANewLabel() {
        enrolWithGraph(a, acm, acm + "/author_ref");
        enrolWithGraph(b, researchers, researchers + "/rid");
        ModelMapping s = suggested(MappingKinds.JOIN, acm + "/author_ref", researchers + "/rid", "join_author_ref_rid");

        service.reviewMapping(tenant, projectId, s.id(), ModelMapping.ACCEPTED, "author|hasAuthor|forward", "same ids");

        assertThat(row(s).status()).isEqualTo(ModelMapping.ACCEPTED);
        assertThat(row(s).label()).isEqualTo("author|hasAuthor|forward");
        assertThat(row(s).comment()).isEqualTo("same ids");
        assertThat(repo.findMappingApplication(tenant, s.id()).orElseThrow().state())
                .isEqualTo(MappingApplicationState.PENDING);
    }

    @Test
    @DisplayName("relabelling an applied alignment requires a full rebuild; re-accepting it unchanged does not (C2 review)")
    void relabellingAnAppliedAlignmentRequiresARebuild() {
        enrolWithGraph(a, acm, acm + "/title");
        enrolWithGraph(b, researchers, researchers + "/name");
        ModelMapping m = service.addMapping(tenant, projectId, MappingKinds.DATATYPE,
                acm + "/title", researchers + "/name", "title", actor, null);
        repo.markMappingsApplied(tenant, UUID.randomUUID(), UUID.randomUUID(), List.of(m.id()));

        service.reviewMapping(tenant, projectId, m.id(), ModelMapping.ACCEPTED, " title ", null);
        assertThat(repo.load(tenant, projectId).model().rebuildRequired()).as("same label, trimmed").isFalse();

        service.reviewMapping(tenant, projectId, m.id(), ModelMapping.ACCEPTED, "heading", null);
        assertThat(repo.load(tenant, projectId).model().rebuildRequired()).isTrue();
    }

    @Test
    @DisplayName("relabelling an alignment no compile has applied requires nothing")
    void relabellingAPendingAlignmentRequiresNoRebuild() {
        enrolWithGraph(a, acm, acm + "/title");
        enrolWithGraph(b, researchers, researchers + "/name");
        ModelMapping m = service.addMapping(tenant, projectId, MappingKinds.DATATYPE,
                acm + "/title", researchers + "/name", "title", actor, null);

        service.reviewMapping(tenant, projectId, m.id(), ModelMapping.ACCEPTED, "heading", null);

        assertThat(repo.load(tenant, projectId).model().rebuildRequired()).isFalse();
    }

    @Test
    @DisplayName("accepting meets D2's duplicate-label refusal, as an add would, and leaves the row suggested")
    void acceptMeetsTheDuplicateLabelRefusal() {
        enrolWithGraph(a, acm, acm + "/id", acm + "/venue");
        enrolWithGraph(b, researchers, researchers + "/id", researchers + "/aff");
        service.addMapping(tenant, projectId, MappingKinds.JOIN, acm + "/id", researchers + "/id",
                "join_id_id", actor, null);
        ModelMapping other = suggested(MappingKinds.JOIN, acm + "/venue", researchers + "/aff", "join_id_id");

        assertThatThrownBy(() -> service.reviewMapping(tenant, projectId, other.id(), ModelMapping.ACCEPTED, null, null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("join_id_id");
        assertThat(row(other).status()).isEqualTo(ModelMapping.SUGGESTED);
    }

    @Test
    @DisplayName("a join whose label and relationship mint one IRI is refused on accept")
    void acceptRefusesAOneIriJoin() {
        enrolWithGraph(a, acm, acm + "/author_ref");
        enrolWithGraph(b, researchers, researchers + "/rid");
        ModelMapping s = suggested(MappingKinds.JOIN, acm + "/author_ref", researchers + "/rid", "k");

        assertThatThrownBy(() -> service.reviewMapping(tenant, projectId, s.id(), ModelMapping.ACCEPTED, "author|author|forward", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("same integrated IRI");
    }

    @Test
    @DisplayName("a blank label is refused, never stored")
    void blankLabelIsRefused() {
        ModelMapping s = suggested(MappingKinds.DATATYPE, acm + "/title", researchers + "/name", "title");

        assertThatThrownBy(() -> service.reviewMapping(tenant, projectId, s.id(), ModelMapping.ACCEPTED, "  ", null))
                .isInstanceOf(IllegalArgumentException.class);
        assertThat(row(s).label()).isEqualTo("title");
    }

    @Test
    @DisplayName("a rejection keeps its reason on the row")
    void rejectKeepsItsReason() {
        ModelMapping s = suggested(MappingKinds.DATATYPE, acm + "/title", researchers + "/name", "title");

        service.reviewMapping(tenant, projectId, s.id(), ModelMapping.REJECTED, null, "names, not titles");

        assertThat(row(s).status()).isEqualTo(ModelMapping.REJECTED);
        assertThat(row(s).comment()).isEqualTo("names, not titles");
    }

    @Test
    @DisplayName("a reason longer than the queue shows is refused")
    void anOverlongReasonIsRefused() {
        ModelMapping s = suggested(MappingKinds.DATATYPE, acm + "/title", researchers + "/name", "title");

        assertThatThrownBy(() -> service.reviewMapping(tenant, projectId, s.id(), ModelMapping.REJECTED, null, "x".repeat(2001)))
                .isInstanceOf(IllegalArgumentException.class);
    }

    @Test
    @DisplayName("discovery candidates are kept as suggested joins with their evidence; a decided pair is not re-proposed, in either direction")
    void keepJoinSuggestions() {
        enrolWithGraph(a, acm, acm + "/author_ref", acm + "/venue", acm + "/id");
        enrolWithGraph(b, researchers, researchers + "/rid", researchers + "/aff", researchers + "/id");
        ModelMapping rejected = suggested(MappingKinds.JOIN, researchers + "/aff", acm + "/venue", "join_aff_venue");
        service.reviewMapping(tenant, projectId, rejected.id(), ModelMapping.REJECTED, null, "not a key");

        List<ModelMapping> kept = service.keepJoinSuggestions(tenant, projectId, List.of(
                new IntegrationModelService.JoinSuggestion(acm + "/author_ref", researchers + "/rid",
                        "join_author_ref_rid", "{\"score\":0.49,\"method\":\"exact\"}"),
                // the rejected pair, reversed: remembered, not re-proposed
                new IntegrationModelService.JoinSuggestion(acm + "/venue", researchers + "/aff", "join_venue_aff", "{}"),
                // the same candidate twice in one batch
                new IntegrationModelService.JoinSuggestion(acm + "/author_ref", researchers + "/rid",
                        "join_author_ref_rid", "{}")), actor);

        List<ModelMapping> joins = service.getBundle(tenant, projectId).mappings().stream()
                .filter(m -> MappingKinds.JOIN.equals(m.kind())).toList();
        assertThat(joins).hasSize(2);
        ModelMapping fresh = joins.stream().filter(m -> m.sourceIri().equals(acm + "/author_ref")).findFirst().orElseThrow();
        assertThat(fresh.status()).isEqualTo(ModelMapping.SUGGESTED);
        assertThat(fresh.evidenceJson()).contains("\"score\":0.49");
        assertThat(fresh.author()).isEqualTo(actor);
        assertThat(row(rejected).status()).isEqualTo(ModelMapping.REJECTED);
        // Every candidate pair is answered with the row that now stands for it.
        assertThat(kept).extracting(ModelMapping::id).containsExactlyInAnyOrder(fresh.id(), rejected.id());
    }

    @Test
    @DisplayName("a candidate whose end is a class is refused, as an add of a join would be")
    void keepRefusesAMisshapenCandidate() {
        enrolWithGraph(a, acm, acm + "/author_ref");
        enrolWithGraph(b, researchers, researchers + "/rid");

        assertThatThrownBy(() -> service.keepJoinSuggestions(tenant, projectId, List.of(
                new IntegrationModelService.JoinSuggestion(acm, researchers + "/rid", "join_x", "{}")), actor))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("is a class");
        assertThat(service.getBundle(tenant, projectId).mappings()).isEmpty();
    }

    // ── A relationship name names one join: a query traverses a join by it ──────────

    private final UUID c = UUID.randomUUID();
    private final UUID d = UUID.randomUUID();
    private final String customers = SRC + c + "/customers";
    private final String suppliers = SRC + d + "/suppliers";
    private final String countries = SRC + b + "/countries";

    private void enrolCustomersSuppliersCountries() {
        enrolWithGraph(c, customers, customers + "/custCountry");
        enrolWithGraph(d, suppliers, suppliers + "/suppCountry");
        enrolWithGraph(b, countries, countries + "/code");
    }

    private ModelMapping acceptedJoin(String source, String label) {
        return service.addMapping(tenant, projectId, MappingKinds.JOIN, source, countries + "/code", label, actor, null);
    }

    @Test
    @DisplayName("adding a join whose relationship name an accepted join of another label already has is refused")
    void addRefusesASharedRelationship() {
        enrolCustomersSuppliersCountries();
        acceptedJoin(customers + "/custCountry", "custCountry|hasCountry|forward");

        assertThatThrownBy(() -> acceptedJoin(suppliers + "/suppCountry", "suppCountry|hasCountry|forward"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessage("the relationship name 'hasCountry' is already the relationship of the accepted"
                        + " join labeled 'custCountry', and two joins can share a relationship name"
                        + " only when they share a label and connect the same two classes in the"
                        + " same direction — give this join another relationship name.");
        assertThat(service.getBundle(tenant, projectId).mappings()).hasSize(1);

        ModelMapping own = acceptedJoin(suppliers + "/suppCountry", "suppCountry|suppliedFrom|forward");
        assertThat(own.status()).isEqualTo(ModelMapping.ACCEPTED);
    }

    @Test
    @DisplayName("relationship names compare as minted")
    void sharedRelationshipComparesAsMinted() {
        enrolCustomersSuppliersCountries();
        acceptedJoin(customers + "/custCountry", "custCountry|has country|forward");
        assertThatThrownBy(() -> acceptedJoin(suppliers + "/suppCountry", "suppCountry|has_country|backward"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("relationship name 'has_country'");
    }

    @Test
    @DisplayName("a join without a relationship name has <label>_join, which another join cannot take")
    void defaultRelationshipIsHeld() {
        enrolCustomersSuppliersCountries();
        ModelMapping plain = acceptedJoin(customers + "/custCountry", "a");
        assertThat(plain.status()).isEqualTo(ModelMapping.ACCEPTED);
        assertThatThrownBy(() -> acceptedJoin(suppliers + "/suppCountry", "b|a_join"))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("accepted join labeled 'a'");
    }

    @Test
    @DisplayName("joins sharing both label and relationship are one join edge and stay allowed")
    void sameLabelAndRelationshipIsAllowed() {
        enrolCustomersSuppliersCountries();
        acceptedJoin(customers + "/custCountry", "country|hasCountry|forward");

        ModelMapping second = acceptedJoin(suppliers + "/suppCountry", " country |hasCountry|forward");

        assertThat(second.status()).isEqualTo(ModelMapping.ACCEPTED);
    }

    @Test
    @DisplayName("a suggested, rejected or unlabeled join does not hold its relationship name")
    void onlyAcceptedLabeledJoinsHoldARelationship() {
        enrolCustomersSuppliersCountries();
        suggested(MappingKinds.JOIN, customers + "/custCountry", countries + "/code", "custCountry|hasCountry|forward");
        ModelMapping rejected = suggested(MappingKinds.JOIN, customers + "/custCountry", countries + "/code",
                "other|hasCountry|forward");
        service.reviewMapping(tenant, projectId, rejected.id(), ModelMapping.REJECTED, null, null);
        IntegrationModel model = repo.getOrCreate(tenant, projectId);
        repo.addMapping(tenant, new ModelMapping(UUID.randomUUID(), UUID.fromString(tenant.value()), model.id(),
                MappingKinds.JOIN, customers + "/custCountry", countries + "/code", null, ModelMapping.ACCEPTED,
                null, null, null, Instant.now()));

        ModelMapping added = acceptedJoin(suppliers + "/suppCountry", "suppCountry|hasCountry|forward");

        assertThat(added.status()).isEqualTo(ModelMapping.ACCEPTED);
    }

    @Test
    @DisplayName("accepting a suggestion whose relationship name an accepted join holds is refused, and the row stays suggested")
    void acceptRefusesASharedRelationship() {
        enrolCustomersSuppliersCountries();
        acceptedJoin(customers + "/custCountry", "custCountry|hasCountry|forward");
        ModelMapping s = suggested(MappingKinds.JOIN, suppliers + "/suppCountry", countries + "/code", "join_supp");

        assertThatThrownBy(() -> service.reviewMapping(tenant, projectId, s.id(), ModelMapping.ACCEPTED,
                "suppCountry|hasCountry|forward", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("accepted join labeled 'custCountry'");
        assertThat(row(s).status()).isEqualTo(ModelMapping.SUGGESTED);
    }

    @Test
    @DisplayName("relabeling an accepted join onto another join's relationship name is refused; relabeling it alone is not")
    void relabelRefusesASharedRelationship() {
        enrolCustomersSuppliersCountries();
        acceptedJoin(customers + "/custCountry", "custCountry|hasCountry|forward");
        ModelMapping supp = acceptedJoin(suppliers + "/suppCountry", "suppCountry|suppliedFrom|forward");

        assertThatThrownBy(() -> service.reviewMapping(tenant, projectId, supp.id(), ModelMapping.ACCEPTED,
                "suppCountry|hasCountry|forward", null))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("relationship name 'hasCountry'");
        assertThat(row(supp).label()).isEqualTo("suppCountry|suppliedFrom|forward");

        // Not refused against itself: a new label for the same relationship name.
        service.reviewMapping(tenant, projectId, supp.id(), ModelMapping.ACCEPTED, "supplierCountry|suppliedFrom|forward", null);
        assertThat(row(supp).label()).isEqualTo("supplierCountry|suppliedFrom|forward");
    }
}
