package edu.upc.dtak.aran.core.service;

import edu.upc.dtak.aran.core.domain.AuditEvent;
import edu.upc.dtak.aran.core.domain.LicenseFeature;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.fake.InMemoryProjectRepository;
import edu.upc.dtak.aran.core.fake.InMemoryUserRepository;
import edu.upc.dtak.aran.core.fake.RecordingAuditPort;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.licensing.LicenseService;
import edu.upc.dtak.aran.core.licensing.LicenseLimitExceededException;
import edu.upc.dtak.aran.core.service.ActivityService.Cursor;
import edu.upc.dtak.aran.core.service.ActivityService.Entry;
import edu.upc.dtak.aran.core.service.ActivityService.Filter;
import edu.upc.dtak.aran.core.service.ActivityService.Page;
import edu.upc.dtak.aran.core.service.ActivityService.Scope;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

/**
 * The Activity read (UI audit J7-F9, J7-F10, J1-F11): who sees which lines (UI-OD11), that a line
 * names the people and objects it is about instead of printing ids, and that paging backwards by
 * keyset neither skips nor repeats a line.
 */
@DisplayName("ActivityService — a readable, scoped, pageable audit log")
class ActivityServiceTest {

    private static final UUID TENANT = UUID.fromString("aaaaaaaa-0000-0000-0000-0000000000a1");
    private static final TenantContext CTX = new TenantContext(TENANT.toString());
    private static final Instant T0 = Instant.parse("2026-09-30T10:00:00Z");

    private RecordingAuditPort trail;
    private InMemoryProjectRepository projects;
    private InMemoryUserRepository users;
    private ProjectAccess access;
    private LicenseService licenses;
    private ActivityService service;

    private User alice;
    private User bo;
    private AuthenticatedUser owner;
    private AuthenticatedUser member;
    private Project papers;
    private Project finance;

    @BeforeEach
    void setUp() {
        trail = new RecordingAuditPort();
        projects = new InMemoryProjectRepository();
        users = new InMemoryUserRepository();
        access = mock(ProjectAccess.class);
        licenses = mock(LicenseService.class);
        service = new ActivityService(trail, access, projects, users, licenses);

        alice = users.save(new User(UUID.randomUUID(), "s-alice", "alice@example.org", "Alice Owner", T0));
        bo = users.save(new User(UUID.randomUUID(), "s-bo", "bo@example.org", "Bo Member", T0));
        owner = new AuthenticatedUser(alice.id(), "s-alice", TENANT, TenantRole.OWNER);
        member = new AuthenticatedUser(bo.id(), "s-bo", TENANT, TenantRole.MEMBER);
        papers = projects.save(CTX, new Project(UUID.randomUUID(), TENANT, "papers", "", alice.id(), T0));
        finance = projects.save(CTX, new Project(UUID.randomUUID(), TENANT, "finance", "", alice.id(), T0));
        // Bo belongs to papers only.
        when(access.readableProjectIds(member)).thenReturn(Set.of(papers.id()));
    }

    private AuditEvent record(Instant at, UUID actor, String action, String targetType, UUID target,
                              Map<String, String> metadata) {
        AuditEvent event = new AuditEvent(UUID.randomUUID(), TENANT, actor, action, targetType, target,
                metadata, at);
        trail.record(CTX, event);
        return event;
    }

    private void seedMixedLog() {
        record(T0.plusSeconds(1), alice.id(), "project.created", "project", papers.id(), Map.of("name", "papers"));
        record(T0.plusSeconds(2), alice.id(), "project.created", "project", finance.id(), Map.of("name", "finance"));
        record(T0.plusSeconds(3), alice.id(), "tenant.member.added", "tenant", TENANT,
                Map.of("addedUserId", bo.id().toString(), "role", "MEMBER"));
        record(T0.plusSeconds(4), alice.id(), "token.created", "token", UUID.randomUUID(),
                Map.of("name", "notebook", "scope", "READ"));
        record(T0.plusSeconds(5), alice.id(), "schema.promoted", "schema_version", UUID.randomUUID(),
                Map.of("version", "3", AuditService.PROJECT_ID_KEY, papers.id().toString()));
        record(T0.plusSeconds(6), alice.id(), "schema.promoted", "schema_version", UUID.randomUUID(),
                Map.of("version", "4"));
    }

    private static List<String> actions(Page page) {
        return page.entries().stream().map(Entry::action).toList();
    }

    @Test
    @DisplayName("UI-OD11: an owner reads the tenant's whole log, newest first")
    void ownerReadsEverything() {
        seedMixedLog();

        Page page = service.page(owner, Filter.none(), 50);

        assertThat(page.scope()).isEqualTo(Scope.TENANT);
        assertThat(actions(page)).containsExactly("schema.promoted", "schema.promoted", "token.created",
                "tenant.member.added", "project.created", "project.created");
        assertThat(page.hasMore()).isFalse();
        assertThat(page.next()).isNull();
    }

    @Test
    @DisplayName("UI-OD11: a member reads only the lines of projects they belong to — no governance, no other project, no tenant-wide promote")
    void memberReadsOnlyTheirProjects() {
        seedMixedLog();

        Page page = service.page(member, Filter.none(), 50);

        assertThat(page.scope()).isEqualTo(Scope.PROJECTS);
        assertThat(page.entries()).extracting(Entry::action, Entry::projectName)
                .containsExactly(
                        org.assertj.core.groups.Tuple.tuple("schema.promoted", "papers"),
                        org.assertj.core.groups.Tuple.tuple("project.created", "papers"));
    }

    @Test
    @DisplayName("a member who belongs to no project reads nothing — an empty page, not the tenant's log")
    void memberWithNoProjectReadsNothing() {
        seedMixedLog();
        when(access.readableProjectIds(member)).thenReturn(Set.of());

        Page page = service.page(member, Filter.none(), 50);

        assertThat(page.entries()).isEmpty();
        assertThat(page.scope()).isEqualTo(Scope.PROJECTS);
    }

    @Test
    @DisplayName("a member asking for a project they cannot see gets an empty page, not a refusal that confirms it exists")
    void memberAskingForAnotherProjectGetsNothing() {
        seedMixedLog();

        Page page = service.page(member, new Filter(finance.id(), List.of(), null, null, null, null), 50);

        assertThat(page.entries()).isEmpty();
    }

    @Test
    @DisplayName("an owner can narrow to one project")
    void ownerNarrowsToAProject() {
        seedMixedLog();

        Page page = service.page(owner, new Filter(finance.id(), List.of(), null, null, null, null), 50);

        assertThat(page.entries()).extracting(Entry::projectName).containsExactly("finance");
    }

    @Test
    @DisplayName("a line names its actor, the person it is about, and what its target is called — never an id as a name")
    void linesAreReadable() {
        seedMixedLog();

        List<Entry> lines = service.page(owner, Filter.none(), 50).entries();

        Entry added = lines.stream().filter(e -> e.action().equals("tenant.member.added")).findFirst().orElseThrow();
        assertThat(added.actorName()).isEqualTo("Alice Owner");
        assertThat(added.subjectName()).isEqualTo("Bo Member");
        assertThat(added.detail()).containsEntry("role", "MEMBER");
        Entry token = lines.stream().filter(e -> e.action().equals("token.created")).findFirst().orElseThrow();
        assertThat(token.targetLabel()).isEqualTo("notebook");
        List<String> schemaLabels = lines.stream().filter(e -> e.action().equals("schema.promoted"))
                .map(Entry::targetLabel).toList();
        assertThat(schemaLabels).containsExactly("v4", "v3");
        Entry created = lines.stream().filter(e -> e.projectName() != null && e.action().equals("project.created"))
                .findFirst().orElseThrow();
        assertThat(created.targetLabel()).isEqualTo(created.projectName());
    }

    @Test
    @DisplayName("a user or project that no longer exists comes back unnamed, for the page to say in words")
    void goneObjectsAreUnnamed() {
        UUID gone = UUID.randomUUID();
        UUID goneProject = UUID.randomUUID();
        record(T0.plusSeconds(1), gone, "tenant.member.removed", "tenant", TENANT,
                Map.of("removedUserId", gone.toString(), "tokensRevoked", "2"));
        record(T0.plusSeconds(2), alice.id(), "worksheet.deleted", "worksheet", UUID.randomUUID(),
                Map.of(AuditService.PROJECT_ID_KEY, goneProject.toString(), "title", "Monthly papers"));

        List<Entry> lines = service.page(owner, Filter.none(), 50).entries();

        Entry removed = lines.get(1);
        assertThat(removed.actorId()).isEqualTo(gone);
        assertThat(removed.actorName()).isNull();
        assertThat(removed.subjectName()).isNull();
        Entry sheet = lines.get(0);
        assertThat(sheet.targetLabel()).isEqualTo("Monthly papers");
        assertThat(sheet.projectId()).isEqualTo(goneProject);
        assertThat(sheet.projectName()).isNull();
    }

    @Test
    @DisplayName("a project that was deleted still reads by the name its creation line recorded")
    void deletedProjectKeepsItsRecordedName() {
        UUID deleted = UUID.randomUUID();
        record(T0.plusSeconds(1), alice.id(), "project.created", "project", deleted, Map.of("name", "old-project"));

        Entry line = service.page(owner, Filter.none(), 50).entries().get(0);

        assertThat(line.projectName()).isEqualTo("old-project");
        assertThat(line.targetLabel()).isEqualTo("old-project");
    }

    @Test
    @DisplayName("filters narrow by action, actor and time")
    void filters() {
        seedMixedLog();
        record(T0.plusSeconds(7), bo.id(), "worksheet.saved", "worksheet", UUID.randomUUID(),
                Map.of(AuditService.PROJECT_ID_KEY, papers.id().toString(), "title", "w", "version", "2", "tabs", "1"));

        assertThat(actions(service.page(owner,
                new Filter(null, List.of("token.created", "tenant.member.added"), null, null, null, null), 50)))
                .containsExactly("token.created", "tenant.member.added");
        assertThat(actions(service.page(owner, new Filter(null, List.of(), bo.id(), null, null, null), 50)))
                .containsExactly("worksheet.saved");
        // [from, to): the 3rd and 4th second.
        assertThat(actions(service.page(owner,
                new Filter(null, List.of(), null, T0.plusSeconds(3), T0.plusSeconds(5), null), 50)))
                .containsExactly("token.created", "tenant.member.added");
    }

    @Test
    @DisplayName("paging back by cursor returns every line once, in order, and says when there is no more")
    void pagesByKeyset() {
        List<UUID> ids = new ArrayList<>();
        for (int i = 1; i <= 5; i++) {
            ids.add(record(T0.plusSeconds(i), alice.id(), "project.created", "project", papers.id(),
                    Map.of("name", "papers")).id());
        }

        Page first = service.page(owner, Filter.none(), 2);
        assertThat(first.entries()).extracting(Entry::id).containsExactly(ids.get(4), ids.get(3));
        assertThat(first.hasMore()).isTrue();
        Cursor next = first.next();
        assertThat(next).isNotNull();

        Page second = service.page(owner, new Filter(null, List.of(), null, null, null, next), 2);
        assertThat(second.entries()).extracting(Entry::id).containsExactly(ids.get(2), ids.get(1));
        assertThat(second.hasMore()).isTrue();

        Page third = service.page(owner, new Filter(null, List.of(), null, null, null, second.next()), 2);
        assertThat(third.entries()).extracting(Entry::id).containsExactly(ids.get(0));
        assertThat(third.hasMore()).isFalse();
        assertThat(third.next()).isNull();
    }

    @Test
    @DisplayName("two lines recorded in the same instant are neither skipped nor repeated across a page boundary")
    void sameInstantTieIsStable() {
        Instant same = T0.plusSeconds(1);
        List<AuditEvent> tied = new ArrayList<>();
        for (int i = 0; i < 4; i++) {
            tied.add(record(same, alice.id(), "project.created", "project", papers.id(), Map.of("name", "papers")));
        }

        List<UUID> seen = new ArrayList<>();
        Cursor cursor = null;
        for (int page = 0; page < 4; page++) {
            Page p = service.page(owner, new Filter(null, List.of(), null, null, null, cursor), 1);
            p.entries().forEach(e -> seen.add(e.id()));
            cursor = p.next();
        }

        assertThat(seen).hasSize(4).doesNotHaveDuplicates()
                .containsExactlyInAnyOrderElementsOf(tied.stream().map(AuditEvent::id).toList());
    }

    @Test
    @DisplayName("a page asks for at most 500 lines whatever the caller says, and at least one")
    void limitIsClamped() {
        for (int i = 0; i < 3; i++) {
            record(T0.plusSeconds(i), alice.id(), "project.created", "project", papers.id(), Map.of("name", "papers"));
        }

        assertThat(service.page(owner, Filter.none(), 0).entries()).hasSize(1);
        assertThat(service.page(owner, Filter.none(), 100_000).entries()).hasSize(3);
        assertThat(ActivityService.MAX_LIMIT).isEqualTo(500);
    }

    @Test
    @DisplayName("recent() is the first page: the dashboard's feed is the Activity page's newest lines, scoped the same way")
    void recentIsTheFirstPage() {
        seedMixedLog();

        assertThat(service.recent(owner, 2)).extracting(Entry::action)
                .containsExactly("schema.promoted", "schema.promoted");
        assertThat(service.recent(member, 15)).extracting(Entry::action)
                .containsExactly("schema.promoted", "project.created");
        // The unscoped log is never consulted for a member: nothing of another project leaks into the lines.
        assertThat(service.recent(member, 15)).extracting(Entry::projectId)
                .containsOnly(papers.id());
    }

    @Test
    @DisplayName("export: an owner on a plan with the feature gets the lines under the filter, newest first, not truncated")
    void ownerExports() {
        seedMixedLog();

        ActivityService.Export export = service.export(owner,
                new Filter(null, List.of("token.created", "tenant.member.added"), null, null, null, null));

        assertThat(export.entries()).extracting(Entry::action).containsExactly("token.created", "tenant.member.added");
        assertThat(export.truncated()).isFalse();
        verify(licenses).requireFeature(owner, LicenseFeature.AUDIT_LOG_EXPORT);
    }

    @Test
    @DisplayName("export: a member cannot — it is an owner's act — and the licence is not even asked")
    void memberCannotExport() {
        seedMixedLog();

        assertThatThrownBy(() -> service.export(member, Filter.none())).isInstanceOf(AccessDeniedException.class);
        verifyNoInteractions(licenses);
    }

    @Test
    @DisplayName("export: a plan without the feature is refused with the licence's own error, and nothing is read")
    void planWithoutTheFeature() {
        seedMixedLog();
        doThrow(new LicenseLimitExceededException("feature.audit_log_export", 0, 0))
                .when(licenses).requireFeature(owner, LicenseFeature.AUDIT_LOG_EXPORT);

        assertThatThrownBy(() -> service.export(owner, Filter.none()))
                .isInstanceOf(LicenseLimitExceededException.class);
    }

    @Test
    @DisplayName("export: past the cap the newest lines are kept and the file says it left older ones out")
    void exportIsCappedAndSaysSo() {
        for (int i = 0; i < ActivityService.EXPORT_LIMIT + 1; i++) {
            record(T0.plusSeconds(i), alice.id(), "project.created", "project", papers.id(), Map.of("name", "papers"));
        }

        ActivityService.Export export = service.export(owner, Filter.none());

        assertThat(export.entries()).hasSize(ActivityService.EXPORT_LIMIT);
        assertThat(export.truncated()).isTrue();
        // The oldest line is the one left out.
        assertThat(export.entries().get(0).occurredAt()).isEqualTo(T0.plusSeconds(ActivityService.EXPORT_LIMIT));
        assertThat(export.entries().get(export.entries().size() - 1).occurredAt()).isEqualTo(T0.plusSeconds(1));
    }

    @Test
    @DisplayName("export: exactly the cap is not truncated")
    void exactlyTheCapIsWhole() {
        for (int i = 0; i < ActivityService.EXPORT_LIMIT; i++) {
            record(T0.plusSeconds(i), alice.id(), "project.created", "project", papers.id(), Map.of("name", "papers"));
        }

        ActivityService.Export export = service.export(owner, Filter.none());

        assertThat(export.entries()).hasSize(ActivityService.EXPORT_LIMIT);
        assertThat(export.truncated()).isFalse();
    }
}
