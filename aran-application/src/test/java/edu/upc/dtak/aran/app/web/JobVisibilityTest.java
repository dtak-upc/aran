package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.Project;
import edu.upc.dtak.aran.core.domain.TenantRole;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.identity.ProjectAccess;
import edu.upc.dtak.aran.core.service.JobService;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import java.time.Instant;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.Set;
import java.util.UUID;
import org.jspecify.annotations.Nullable;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

/**
 * The job read routes' project gate, Docker-free; {@code ProjectScopedAuthorizationIT} pins the
 * same rule over HTTP against Postgres.
 */
@DisplayName("JobVisibility — a project-scoped job is readable only by the project's members")
class JobVisibilityTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final UUID MINE = UUID.randomUUID();
    private static final UUID THEIRS = UUID.randomUUID();

    private final AuthenticatedUser caller =
            new AuthenticatedUser(UUID.randomUUID(), "bob", TENANT, TenantRole.MEMBER);
    private final JobService jobService = mock(JobService.class);
    private final ProjectAccess projectAccess = mock(ProjectAccess.class);
    private final JobVisibility visibility = new JobVisibility(jobService, projectAccess);

    {
        when(projectAccess.requireReadable(caller, MINE)).thenReturn(new Project(MINE, TENANT,
                "mine", "", caller.userId(), Instant.now(), "#000000", "PRIVATE", "ACTIVE", 0));
        when(projectAccess.requireReadable(caller, THEIRS))
                .thenThrow(new ResourceNotFoundException("project not found: " + THEIRS));
        when(projectAccess.readableProjectIds(caller)).thenReturn(Set.of(MINE));
    }

    private static Job job(@Nullable UUID projectId) {
        return Job.pending(UUID.randomUUID(), TENANT, projectId, "model:compile", Map.of(), null,
                Instant.now());
    }

    private void stored(Job job) {
        when(jobService.find(any(), eq(job.id()))).thenReturn(Optional.of(job));
    }

    @Test
    @DisplayName("another project's job is not found, and the answer does not name the project")
    void anotherProjectsJobIsNotFound() {
        Job theirs = job(THEIRS);
        stored(theirs);

        assertThatThrownBy(() -> visibility.requireVisible(caller, theirs.id()))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessageContaining(theirs.id().toString())
                .hasMessageNotContaining(THEIRS.toString());
    }

    @Test
    @DisplayName("the caller's own project's job is readable; a job filed under no project is nobody's")
    void visibleJobIsReadableAndUnscopedIsNot() {
        Job mine = job(MINE);
        Job unscoped = job(null);
        stored(mine);
        stored(unscoped);

        assertThat(visibility.requireVisible(caller, mine.id())).isEqualTo(mine);
        assertThatThrownBy(() -> visibility.requireVisible(caller, unscoped.id()))
                .isInstanceOf(ResourceNotFoundException.class)
                .hasMessage("job " + unscoped.id() + " not found");
    }

    @Test
    @DisplayName("an open event stream asks the project again: a job of a project the caller has left is no longer theirs")
    void aStreamAsksTheProjectAgain() {
        assertThat(visibility.mayStillRead(caller, job(MINE))).isTrue();
        assertThat(visibility.mayStillRead(caller, job(THEIRS))).isFalse();
        assertThat(visibility.mayStillRead(caller, job(null))).isFalse();
    }

    @Test
    @DisplayName("the listing asks only for the projects the caller reads, in the query")
    void listingAsksOnlyForReadableProjects() {
        Job mine = job(MINE);
        when(jobService.listRecent(any(), eq(Set.of(MINE)), eq(20))).thenReturn(List.of(mine));

        assertThat(visibility.listRecent(caller, null, 20)).containsExactly(mine);
        verify(jobService).listRecent(any(), eq(Set.of(MINE)), eq(20));
    }

    @Test
    @DisplayName("listing by a project the caller cannot see is not found, before any job is read")
    void listingByAnInvisibleProjectIsNotFound() {
        assertThatThrownBy(() -> visibility.listRecent(caller, THEIRS, 20))
                .isInstanceOf(ResourceNotFoundException.class);
        verifyNoInteractions(jobService);

        visibility.listRecent(caller, MINE, 20);
        verify(jobService).listRecent(any(), eq(Set.of(MINE)), eq(20));
    }
}
