package edu.upc.dtak.aran.app.config;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockingDetails;
import static org.mockito.Mockito.verify;

import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.JobRepository;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.jdbc.autoconfigure.JdbcConnectionDetails;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;
import org.springframework.context.SmartLifecycle;

/**
 * The sweep fails every PENDING dataset, which is only safe while no request can have started a
 * job in this process. The web server and the scheduler start as lifecycle beans once the context
 * has refreshed, so the sweep must have run by the time the first lifecycle bean starts.
 */
@DisplayName("Orphaned-job sweep — runs before the web server and the scheduler start")
class OrphanedJobSweepOrderTest {

    private final JobRepository jobs = mock(JobRepository.class);

    /** Stands for the web server: what it saw of the sweep when it was started. */
    static class FirstLifecycle implements SmartLifecycle {
        final AtomicReference<Boolean> sweptWhenStarted = new AtomicReference<>();
        private final JobRepository jobs;
        private boolean running;

        FirstLifecycle(JobRepository jobs) {
            this.jobs = jobs;
        }

        @Override
        public void start() {
            sweptWhenStarted.set(!mockingDetails(jobs).getInvocations().isEmpty());
            running = true;
        }

        @Override
        public void stop() {
            running = false;
        }

        @Override
        public boolean isRunning() {
            return running;
        }

        @Override
        public int getPhase() {
            return Integer.MIN_VALUE;
        }
    }

    @Test
    @DisplayName("the sweep has run when the earliest lifecycle bean starts")
    void sweepRunsBeforeAnyLifecycleStarts() {
        new ApplicationContextRunner()
                .withPropertyValues("aran.single-instance.enforce=false")
                .withBean(JobRepository.class, () -> jobs)
                .withBean(DataProductRepository.class, () -> mock(DataProductRepository.class))
                .withBean(DatasetRepository.class, () -> mock(DatasetRepository.class))
                .withBean(IntegrationModelRepository.class, () -> mock(IntegrationModelRepository.class))
                .withBean(FirstLifecycle.class, () -> new FirstLifecycle(jobs))
                // The lock's constructor needs connection details even when it is off.
                .withBean(JdbcConnectionDetails.class,
                        () -> mock(JdbcConnectionDetails.class))
                .withUserConfiguration(SingleInstanceLock.class, OrphanedJobSweep.class)
                .run(context -> {
                    assertThat(context).hasNotFailed();
                    assertThat(context.getBean(FirstLifecycle.class).sweptWhenStarted.get())
                            .as("an ApplicationRunner sweeps after the server already serves")
                            .isTrue();
                    verify(jobs).failOrphaned(anyString(), anyString(), any());
                });
    }
}
