package edu.upc.dtak.aran.core.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import edu.upc.dtak.aran.core.domain.AuditEvent;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.domain.User;
import edu.upc.dtak.aran.core.domain.worksheet.Worksheet;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetTab;
import edu.upc.dtak.aran.core.domain.worksheet.WorksheetTitles;
import edu.upc.dtak.aran.core.fake.InMemoryUserRepository;
import edu.upc.dtak.aran.core.fake.InMemoryWorksheetRepository;
import edu.upc.dtak.aran.core.fake.RecordingAuditPort;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.tenant.TenantContext;
import java.time.Instant;
import java.util.Collection;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

@DisplayName("WorksheetService — owner writes, project reads, every save names its version (W-B9)")
class WorksheetServiceTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID PROJECT = UUID.randomUUID();

    private final InMemoryWorksheetRepository repository = new InMemoryWorksheetRepository();
    private final InMemoryUserRepository users = new InMemoryUserRepository();
    private final RecordingAuditPort trail = new RecordingAuditPort();
    private final WorksheetService service = new WorksheetService(repository, users, new AuditService(trail));

    private final AuthenticatedUser owner = user("Ada Owner");
    private final AuthenticatedUser colleague = user("Bo Colleague");

    private AuthenticatedUser user(String name) {
        User u = users.save(new User(UUID.randomUUID(), "sub-" + name, name.replace(' ', '.') + "@x", name, Instant.now()));
        return new AuthenticatedUser(u.id(), u.subject(), TENANT, TenantRole.MEMBER);
    }

    private static List<WorksheetTab> tabs(String oql) {
        return List.of(new WorksheetTab("t1", "Query 1", "oql", oql, "", null));
    }

    @Test
    @DisplayName("create stores version 1 owned by the caller, and audits the title, never the text")
    void createAudits() {
        Worksheet w = service.create(owner, PROJECT, "  Monthly papers  ", tabs("SELECT P.* FROM P"));

        assertThat(w.version()).isEqualTo(1);
        assertThat(w.ownerId()).isEqualTo(owner.userId());
        assertThat(w.title()).isEqualTo("Monthly papers");
        AuditEvent line = trail.withAction("worksheet.created").getFirst();
        assertThat(line.targetId()).isEqualTo(w.id());
        assertThat(line.metadata()).containsEntry("projectId", PROJECT.toString())
                .containsEntry("title", "Monthly papers").containsEntry("tabs", "1");
        assertThat(line.metadata().values()).noneMatch(v -> v.contains("SELECT"));
    }

    @Test
    @DisplayName("a save names the version it edited, and moves it on by one")
    void saveMovesTheVersion() {
        Worksheet w = service.create(owner, PROJECT, "W", tabs("SELECT A.* FROM A"));
        Worksheet saved = service.save(owner, PROJECT, w.id(), 1, "W renamed", tabs("SELECT B.* FROM B"));

        assertThat(saved.version()).isEqualTo(2);
        assertThat(service.get(owner, PROJECT, w.id()).tabs().getFirst().oql()).isEqualTo("SELECT B.* FROM B");
        assertThat(trail.withAction("worksheet.saved").getFirst().metadata()).containsEntry("version", "2");
    }

    @Test
    @DisplayName("a save from a browser that opened an older version is a 409, and stores nothing")
    void staleSaveConflicts() {
        Worksheet w = service.create(owner, PROJECT, "W", tabs("SELECT A.* FROM A"));
        service.save(owner, PROJECT, w.id(), 1, "W", tabs("SELECT B.* FROM B"));

        assertThatThrownBy(() -> service.save(owner, PROJECT, w.id(), 1, "W", tabs("SELECT C.* FROM C")))
                .isInstanceOf(ConflictException.class)
                .hasMessageContaining("v1; it is now v2")
                .satisfies(e -> assertThat(((ConflictException) e).errorCode()).isEqualTo("VERSION_CONFLICT"));
        assertThat(service.get(owner, PROJECT, w.id()).tabs().getFirst().oql()).isEqualTo("SELECT B.* FROM B");
    }

    @Test
    @DisplayName("a save that loses the race at the store is a 409 too — the check and the write are one step")
    void lostRaceConflicts() {
        Worksheet w = service.create(owner, PROJECT, "W", tabs("SELECT A.* FROM A"));
        // Another save lands between this one's read and its write: the compare-and-set refuses it.
        WorksheetService racing = new WorksheetService(new InMemoryWorksheetRepository() {
            @Override
            public java.util.Optional<Worksheet> findById(edu.upc.dtak.aran.core.tenant.TenantContext t, UUID id) {
                return repository.findById(t, id);
            }

            @Override
            public boolean update(edu.upc.dtak.aran.core.tenant.TenantContext t, Worksheet saved, long expected) {
                repository.bumpVersion(saved.id());
                return repository.update(t, saved, expected);
            }
        }, users, new AuditService(trail));

        assertThatThrownBy(() -> racing.save(owner, PROJECT, w.id(), 1, "W", tabs("SELECT C.* FROM C")))
                .isInstanceOf(ConflictException.class);
        assertThat(trail.withAction("worksheet.saved")).isEmpty();
    }

    @Test
    @DisplayName("another member reads it, and is refused a save or a delete with the way out named")
    void onlyTheOwnerWrites() {
        Worksheet w = service.create(owner, PROJECT, "Ada's", tabs("SELECT A.* FROM A"));

        assertThat(service.get(colleague, PROJECT, w.id()).title()).isEqualTo("Ada's");
        assertThat(service.list(colleague, PROJECT)).extracting(s -> s.id()).containsExactly(w.id());
        assertThatThrownBy(() -> service.save(colleague, PROJECT, w.id(), 1, "mine", tabs("SELECT B.* FROM B")))
                .isInstanceOf(AccessDeniedException.class)
                .hasMessageContaining("Duplicate it to edit");
        assertThatThrownBy(() -> service.delete(colleague, PROJECT, w.id(), null))
                .isInstanceOf(AccessDeniedException.class);
    }

    @Test
    @DisplayName("a worksheet is found only under its own project")
    void otherProjectIsNotFound() {
        Worksheet w = service.create(owner, PROJECT, "W", tabs("SELECT A.* FROM A"));
        assertThatThrownBy(() -> service.get(owner, UUID.randomUUID(), w.id()))
                .isInstanceOf(ResourceNotFoundException.class);
    }

    @Test
    @DisplayName("delete checks a sent version, removes the row and audits it")
    void deleteChecksTheVersion() {
        Worksheet w = service.create(owner, PROJECT, "W", tabs("SELECT A.* FROM A"));
        service.save(owner, PROJECT, w.id(), 1, "W", tabs("SELECT B.* FROM B"));

        assertThatThrownBy(() -> service.delete(owner, PROJECT, w.id(), 1L)).isInstanceOf(ConflictException.class);
        service.delete(owner, PROJECT, w.id(), 2L);

        assertThat(service.list(owner, PROJECT)).isEmpty();
        assertThat(trail.withAction("worksheet.deleted").getFirst().metadata()).containsEntry("title", "W");
    }

    @Test
    @DisplayName("an over-cap save is a 400 with its reason, whatever its version")
    void capsAreTheCallersError() {
        Worksheet w = service.create(owner, PROJECT, "W", tabs("SELECT A.* FROM A"));
        assertThatThrownBy(() -> service.save(owner, PROJECT, w.id(), 1, "W", tabs("x".repeat(64 * 1024 + 1))))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("64 KB");
        assertThatThrownBy(() -> service.create(owner, PROJECT, " ", tabs("")))
                .isInstanceOf(IllegalArgumentException.class)
                .hasMessageContaining("needs a name");
    }

    @Test
    @DisplayName("a products listing's origin names are one read for every worksheet, the project's only")
    void originTitlesInOneRead() {
        Worksheet a = service.create(owner, PROJECT, "Papers by month", List.of(
                new WorksheetTab("t1", "Titles", "oql", "SELECT A.* FROM A", "", null),
                new WorksheetTab("t2", "Counts", "oql", "SELECT COUNT(*) AS n FROM A", "", null)));
        Worksheet b = service.create(owner, PROJECT, "Venues", tabs("SELECT B.* FROM B"));
        Worksheet elsewhere = service.create(owner, UUID.randomUUID(), "Elsewhere", tabs("SELECT C.* FROM C"));
        int[] reads = {0, 0};
        WorksheetService counted = new WorksheetService(new InMemoryWorksheetRepository() {
            @Override
            public Optional<Worksheet> findById(TenantContext t, UUID id) {
                reads[0]++;
                return repository.findById(t, id);
            }

            @Override
            public List<Worksheet> findAllById(TenantContext t, Collection<UUID> ids) {
                reads[1]++;
                return ids.stream().map(id -> repository.findById(t, id)).flatMap(Optional::stream).toList();
            }
        }, users, new AuditService(trail));

        Map<UUID, WorksheetTitles> titles = counted.titles(owner, PROJECT,
                List.of(a.id(), b.id(), elsewhere.id(), UUID.randomUUID()));

        assertThat(titles).containsOnlyKeys(a.id(), b.id());
        assertThat(titles.get(a.id()).title()).isEqualTo("Papers by month");
        assertThat(titles.get(a.id()).tabTitles()).isEqualTo(Map.of("t1", "Titles", "t2", "Counts"));
        assertThat(reads).as("one batched read, no read per worksheet").containsExactly(0, 1);
        assertThat(counted.titles(owner, PROJECT, List.of())).isEmpty();
        assertThat(reads[1]).as("nothing to name, nothing read").isEqualTo(1);
    }

    @Test
    @DisplayName("owner names come from the user rows")
    void ownerNames() {
        assertThat(service.ownerNames(List.of(owner.userId(), colleague.userId(), UUID.randomUUID())))
                .containsEntry(owner.userId(), "Ada Owner")
                .containsEntry(colleague.userId(), "Bo Colleague")
                .hasSize(2);
    }
}
