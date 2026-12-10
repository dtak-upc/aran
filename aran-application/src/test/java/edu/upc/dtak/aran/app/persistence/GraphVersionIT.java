package edu.upc.dtak.aran.app.persistence;

import edu.upc.dtak.aran.app.testsupport.TenantSeeder;
import edu.upc.dtak.aran.app.BaseIntegrationTest;
import edu.upc.dtak.aran.core.domain.GraphVersion;
import edu.upc.dtak.aran.core.domain.GraphVersionPort;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.transaction.annotation.Transactional;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("Graph Versioning database operations and tenant isolation")
class GraphVersionIT extends BaseIntegrationTest {

    @Autowired
    private GraphVersionPort graphVersionPort;

    @Autowired
    private TenantRepository tenantRepository;

    @Autowired
    private JdbcTemplate jdbc;

    @Autowired
    private edu.upc.dtak.aran.core.domain.UserRepository users;

    @Autowired
    private edu.upc.dtak.aran.core.domain.ProjectRepository projects;

    private UUID projectOf(UUID tenantId) {
        return TenantSeeder.project(users, projects, tenantId);
    }

    @Test
    @Transactional
    @DisplayName("should save, find, and isolate tenant graph versions")
    void database_isolation_for_graph_versions() {
        var suffix = UUID.randomUUID().toString().substring(0, 8);

        var tenantAId = UUID.randomUUID();
        var tenantBId = UUID.randomUUID();

        tenantRepository.save(new Tenant(tenantAId, "tenant-ga-" + suffix, "Tenant GA", Instant.now()));
        tenantRepository.save(new Tenant(tenantBId, "tenant-gb-" + suffix, "Tenant GB", Instant.now()));

        var ctxA = new TenantContext(tenantAId.toString());
        var ctxB = new TenantContext(tenantBId.toString());
        var projectA = projectOf(tenantAId);
        var projectB = projectOf(tenantBId);

        // Create version 1 (ACTIVE) and 2 (DRAFT) under Tenant A
        var draft1A = new GraphVersion(UUID.randomUUID(), tenantAId, projectA, 1, "ACTIVE", Instant.now(), null, Instant.now(), "v1");
        var draft2A = new GraphVersion(UUID.randomUUID(), tenantAId, projectA, 2, "DRAFT", Instant.now(), null, null, "v2");
        graphVersionPort.save(ctxA, draft1A);
        graphVersionPort.save(ctxA, draft2A);

        // Create version 1 (DRAFT) under Tenant B
        var draft1B = new GraphVersion(UUID.randomUUID(), tenantBId, projectB, 1, "DRAFT", Instant.now(), null, null, "v1b");
        graphVersionPort.save(ctxB, draft1B);

        var activeA = graphVersionPort.findCurrentActive(ctxA, projectA);
        assertThat(activeA).isPresent();
        assertThat(activeA.get().id()).isEqualTo(draft1A.id());
        assertThat(activeA.get().status()).isEqualTo("ACTIVE");

        // Tenant B has only a DRAFT version, so it has no active one.
        var activeB = graphVersionPort.findCurrentActive(ctxB, projectB);
        assertThat(activeB).isEmpty();

        var latestA = graphVersionPort.findLatest(ctxA, projectA);
        assertThat(latestA).isPresent();
        assertThat(latestA.get().id()).isEqualTo(draft2A.id());
        assertThat(latestA.get().versionNumber()).isEqualTo(2);

        var latestB = graphVersionPort.findLatest(ctxB, projectB);
        assertThat(latestB).isPresent();
        assertThat(latestB.get().id()).isEqualTo(draft1B.id());
        assertThat(latestB.get().versionNumber()).isEqualTo(1);
    }

    @Test
    @DisplayName("activate demotes the ACTIVE row and promotes the draft in one write the one-ACTIVE index accepts")
    void activate_flips_both_rows() {
        var tenantId = UUID.randomUUID();
        tenantRepository.save(new Tenant(tenantId, "tenant-act-" + tenantId, "Tenant Act", Instant.now()));
        var ctx = new TenantContext(tenantId.toString());
        var project = projectOf(tenantId);
        var v1 = graphVersionPort.save(ctx,
                new GraphVersion(UUID.randomUUID(), tenantId, project, 1, "ACTIVE", Instant.now(), null, Instant.now(), null));
        var v2 = graphVersionPort.save(ctx,
                new GraphVersion(UUID.randomUUID(), tenantId, project, 2, "DRAFT", Instant.now(), null, null, null));
        Instant promotedAt = Instant.parse("2026-12-01T10:00:00Z");

        var promoted = graphVersionPort.activate(ctx, project, v2.id(), promotedAt);

        assertThat(promoted.status()).isEqualTo("ACTIVE");
        assertThat(promoted.promotedAt()).isEqualTo(promotedAt);
        assertThat(graphVersionPort.findCurrentActive(ctx, project)).map(GraphVersion::id).contains(v2.id());
        assertThat(graphVersionPort.findById(ctx, v1.id())).map(GraphVersion::status).contains("HISTORICAL");
    }

    @Test
    @DisplayName("activate refuses another organisation's version and changes nothing")
    void activate_refuses_another_tenants_version() {
        var mineId = UUID.randomUUID();
        var otherId = UUID.randomUUID();
        tenantRepository.save(new Tenant(mineId, "tenant-am-" + mineId, "Mine", Instant.now()));
        tenantRepository.save(new Tenant(otherId, "tenant-ao-" + otherId, "Other", Instant.now()));
        var mine = new TenantContext(mineId.toString());
        var other = new TenantContext(otherId.toString());
        var mineProject = projectOf(mineId);
        var otherProject = projectOf(otherId);
        var active = graphVersionPort.save(mine,
                new GraphVersion(UUID.randomUUID(), mineId, mineProject, 1, "ACTIVE", Instant.now(), null, Instant.now(), null));
        var theirs = graphVersionPort.save(other,
                new GraphVersion(UUID.randomUUID(), otherId, otherProject, 1, "DRAFT", Instant.now(), null, null, null));

        org.assertj.core.api.Assertions.assertThatThrownBy(
                () -> graphVersionPort.activate(mine, otherProject, theirs.id(), Instant.now()))
                .isInstanceOf(IllegalArgumentException.class);

        assertThat(graphVersionPort.findCurrentActive(mine, mineProject)).map(GraphVersion::id).contains(active.id());
        assertThat(graphVersionPort.findById(other, theirs.id())).map(GraphVersion::status).contains("DRAFT");
    }

    @Test
    @DisplayName("activate is one transaction: when promoting the draft fails, the old row's demotion is rolled back")
    void activate_rolls_back_the_demotion_when_the_promotion_fails() {
        var tenantId = UUID.randomUUID();
        tenantRepository.save(new Tenant(tenantId, "tenant-atx-" + tenantId, "Tenant Atx", Instant.now()));
        var ctx = new TenantContext(tenantId.toString());
        var project = projectOf(tenantId);
        var v1 = graphVersionPort.save(ctx,
                new GraphVersion(UUID.randomUUID(), tenantId, project, 1, "ACTIVE", Instant.now(), null, Instant.now(), null));
        var v2 = graphVersionPort.save(ctx,
                new GraphVersion(UUID.randomUUID(), tenantId, project, 2, "DRAFT", Instant.now(), null, null, null));
        // The second of activate's two updates fails, as a lost connection or a constraint would.
        jdbc.execute("CREATE FUNCTION wb_refuse_activation() RETURNS trigger LANGUAGE plpgsql AS $$ "
                + "BEGIN IF NEW.id = '" + v2.id() + "' AND NEW.status = 'ACTIVE' THEN "
                + "RAISE EXCEPTION 'refused activation'; END IF; RETURN NEW; END $$");
        jdbc.execute("CREATE TRIGGER wb_refuse_activation BEFORE UPDATE ON tenant_graph_version "
                + "FOR EACH ROW EXECUTE FUNCTION wb_refuse_activation()");
        try {
            org.assertj.core.api.Assertions.assertThatThrownBy(
                    () -> graphVersionPort.activate(ctx, project, v2.id(), Instant.now()));
        } finally {
            jdbc.execute("DROP TRIGGER wb_refuse_activation ON tenant_graph_version");
            jdbc.execute("DROP FUNCTION wb_refuse_activation()");
        }

        assertThat(graphVersionPort.findById(ctx, v1.id())).map(GraphVersion::status)
                .as("a demotion committed on its own leaves the organisation with no ACTIVE version")
                .contains("ACTIVE");
        assertThat(graphVersionPort.findById(ctx, v2.id())).map(GraphVersion::status).contains("DRAFT");
    }
}
