package edu.upc.dtak.aran.app.testsupport;

import edu.upc.dtak.aran.app.JwtTestHelper;
import edu.upc.dtak.aran.core.domain.LicensePlan;
import edu.upc.dtak.aran.core.domain.Membership;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.ProjectRepository;
import edu.upc.dtak.aran.core.domain.Tenant;
import edu.upc.dtak.aran.core.domain.TenantRepository;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.UserRepository;
import edu.upc.dtak.aran.core.licensing.LicenseAdminPort;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.springframework.security.test.web.servlet.request.SecurityMockMvcRequestPostProcessors.JwtRequestPostProcessor;

/**
 * Seeds the tenant an integration test acts in, and the people who hold a role in it, through the
 * repositories the test autowires.
 *
 * <p>A plain class rather than a bean: a test configuration or a mock bean would give every class
 * that used it an application context of its own.
 */
public final class TenantSeeder {

    private final TenantRepository tenants;
    private final UserRepository users;
    private final LicenseAdminPort licenseAdmin;

    public TenantSeeder(TenantRepository tenants, UserRepository users, LicenseAdminPort licenseAdmin) {
        this.tenants = tenants;
        this.users = users;
        this.licenseAdmin = licenseAdmin;
    }

    /**
     * A fresh tenant, slug {@code <slugPrefix>-<suffix>} and name {@code <namePrefix> <suffix>} for
     * a random eight-character suffix, licensed on {@code plan} unless it is null.
     */
    public Seeded tenant(String slugPrefix, String namePrefix, @Nullable LicensePlan plan) {
        String suffix = UUID.randomUUID().toString().substring(0, 8);
        UUID tenantId = UUID.randomUUID();
        tenants.save(new Tenant(tenantId, slugPrefix + "-" + suffix, namePrefix + " " + suffix, Instant.now()));
        if (plan != null) {
            licenseAdmin.issueInitialLicense(tenantId, plan);
        }
        return new Seeded(tenantId, suffix);
    }

    /** A user {@code subject}, mailed at {@code <subject>@example.com}, holding {@code role} in the tenant. */
    public Member member(UUID tenantId, String subject, String displayName, TenantRole role) {
        User user = users.save(new User(UUID.randomUUID(), subject, subject + "@example.com", displayName,
                Instant.now()));
        tenants.saveMembership(new Membership(UUID.randomUUID(), user.id(), tenantId, role, Instant.now()));
        return new Member(user, JwtTestHelper.subject(subject, tenantId));
    }

    /**
     * A project of the tenant, created by a fresh user. Every schema version, live schema and engine
     * call belongs to a project, so a test that writes versions seeds one here rather than by hand.
     */
    public static UUID project(UserRepository users, ProjectRepository projects, UUID tenantId) {
        String subject = "project-owner-" + UUID.randomUUID();
        User owner = users.save(new User(UUID.randomUUID(), subject, subject + "@example.com", "Project owner",
                Instant.now()));
        return projects.save(new TenantContext(tenantId.toString()), new Project(UUID.randomUUID(), tenantId,
                "Project " + subject.substring(subject.length() - 8), "", owner.id(), Instant.now())).id();
    }

    /** The suffix is the tenant's own, for names a test wants unique alongside it. */
    public record Seeded(UUID tenantId, String suffix) {
        public TenantContext context() {
            return new TenantContext(tenantId.toString());
        }
    }

    /** {@code as} authenticates a request as this member. */
    public record Member(User user, JwtRequestPostProcessor as) {}
}
