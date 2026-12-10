package edu.upc.dtak.aran.app.config;

import edu.upc.dtak.aran.core.domain.DataProductRepository;
import edu.upc.dtak.aran.core.domain.DatasetRepository;
import edu.upc.dtak.aran.core.domain.IntegrationModelRepository;
import edu.upc.dtak.aran.core.domain.JobRepository;
import java.time.Instant;
import org.jspecify.annotations.NullMarked;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.stereotype.Component;

/**
 * Fails the jobs the previous JVM left behind, so a restart cannot leave a row spinning forever.
 *
 * <p>A row that is PENDING at startup can never run: {@code JobService} dispatches after the
 * insert's commit, and that after-commit hook died with the process. A row that is RUNNING has no
 * thread behind it for the same reason. Neither will ever be written again, and the UI cannot tell
 * either apart from a job that is genuinely working — the JobCard just spins.
 *
 * <p>The same goes for a data product a materialize job had marked MATERIALIZING: only that job's
 * body sets the status, so with the job gone the product would read "materializing" forever and
 * its refresh button stay disabled (UI audit J6-F7). It is failed with a reason that says so; a
 * snapshot it already had keeps serving, as after any failed refresh.
 *
 * <p>And for the two other rows only a job moves on: a dataset saved PENDING before its bootstrap
 * or import job ran (it refused new versions and could only be deleted) becomes FAILED, and the
 * web client shows the orphaned job's reason beside it with a retry; an integration run left
 * RUNNING becomes FAILED as a failed compile leaves it.
 *
 * <p>It runs once every singleton exists, which is before the web server accepts a request and
 * before the scheduler starts (both start when the context finishes refreshing). So no job, and
 * hence no PENDING dataset or RUNNING run, can be live yet in this process — as an
 * {@code ApplicationRunner} it ran after the server was already serving, and could fail a job a
 * request had just started.
 *
 * <p>The sweep is tenant-blind by necessity: startup has no tenant bound, and an orphan is an
 * orphan in whichever tenant owns it.
 *
 * <p><b>Deployment posture.</b> This is correct only when no other backend works on the same
 * database, so {@link SingleInstanceLock} refuses to start a second one before this runs.
 */
@Component
@NullMarked
public class OrphanedJobSweep implements SmartInitializingSingleton {

    private static final Logger log = LoggerFactory.getLogger(OrphanedJobSweep.class);

    /** Distinct from any code a job body can produce, so an orphan is greppable in the job table. */
    public static final String ERROR_CODE = "ORPHANED_ON_RESTART";

    private static final String ERROR_MESSAGE =
            "This job did not survive a restart of Aran and cannot be resumed. Run it again.";

    /** What an interrupted product's {@code lastError} says. */
    public static final String PRODUCT_ERROR =
            "Materialization was interrupted by a restart of Aran and did not finish. Refresh to run it again.";

    /** What an interrupted integration run's {@code errorMessage} says; its code is {@link #ERROR_CODE}. */
    public static final String RUN_ERROR =
            "This run did not survive a restart of Aran and cannot be resumed. Run it again.";

    private final JobRepository jobs;
    private final DataProductRepository products;
    private final DatasetRepository datasets;
    private final IntegrationModelRepository models;

    /**
     * @param singleInstance unused here: taking it is what makes Spring hold the lock before this
     *                       sweep can fail another backend's live jobs
     */
    public OrphanedJobSweep(SingleInstanceLock singleInstance, JobRepository jobs,
                            DataProductRepository products, DatasetRepository datasets,
                            IntegrationModelRepository models) {
        this.jobs = jobs;
        this.products = products;
        this.datasets = datasets;
        this.models = models;
    }

    @Override
    public void afterSingletonsInstantiated() {
        sweep();
    }

    /** @return how many orphaned job rows were failed. */
    public int sweep() {
        int swept = jobs.failOrphaned(ERROR_CODE, ERROR_MESSAGE, Instant.now());
        if (swept > 0) {
            log.warn("Failed {} job(s) left PENDING or RUNNING by a previous run, with error code {}",
                    swept, ERROR_CODE);
        }
        int interrupted = products.failInterruptedMaterializations(PRODUCT_ERROR);
        if (interrupted > 0) {
            log.warn("Failed {} data product(s) left MATERIALIZING by a previous run", interrupted);
        }
        int stranded = datasets.failPendingBootstraps();
        if (stranded > 0) {
            log.warn("Failed {} dataset(s) left PENDING by a previous run", stranded);
        }
        int runs = models.failRunningRuns(ERROR_CODE, RUN_ERROR);
        if (runs > 0) {
            log.warn("Failed {} integration run(s) left RUNNING by a previous run", runs);
        }
        return swept;
    }
}
