package edu.upc.dtak.aran.app.config;

import edu.upc.dtak.aran.core.service.JobService;
import org.jspecify.annotations.NullMarked;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.scheduling.annotation.EnableScheduling;
import org.springframework.scheduling.annotation.Scheduled;
import org.springframework.stereotype.Component;

/**
 * Ticks {@link JobService#endOverdue}, so a job that hangs — a source that stops answering, a
 * native call that never returns — is failed with {@code JOB_TIMEOUT} instead of holding its row
 * RUNNING, and whatever it locked, until the next restart. The decisions are in the service; this
 * class is a timer.
 *
 * <p>Once a minute is enough: the deadline is hours, and a tick only reads the live rows.
 */
@Component
@NullMarked
@EnableScheduling
public class JobDeadlineSweep {

    private static final Logger log = LoggerFactory.getLogger(JobDeadlineSweep.class);

    private final JobService jobs;

    public JobDeadlineSweep(JobService jobs) {
        this.jobs = jobs;
    }

    @Scheduled(initialDelayString = "60s", fixedDelayString = "60s")
    public void endOverdueJobs() {
        try {
            jobs.endOverdue();
        } catch (RuntimeException e) {
            // Nothing is rethrown: the next tick reads the rows again.
            log.warn("Ending overdue jobs failed; the next tick will retry", e);
        }
    }
}
