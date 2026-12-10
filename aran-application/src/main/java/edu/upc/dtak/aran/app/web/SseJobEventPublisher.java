package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.app.web.dto.JobDtos.JobDto;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.service.JobEventPublisher;
import java.io.IOException;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CopyOnWriteArrayList;
import java.util.function.BooleanSupplier;
import org.jspecify.annotations.NullMarked;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;

/**
 * Fans job state changes out to whoever is watching over SSE.
 *
 * <p>Listeners are a convenience, not the record: every event published here was
 * already written to the job row, so a client that never connects — or drops and
 * never comes back — loses nothing it cannot re-read with a GET. That is why a
 * failed send is logged and the emitter dropped, rather than failing the job.
 *
 * <p>On a terminal state the event is sent and then every emitter for that job is
 * completed and forgotten, so the browser's EventSource stops rather than
 * reconnecting forever to a job that will never change again.
 */
@Component
@NullMarked
public class SseJobEventPublisher implements JobEventPublisher {

    private static final Logger log = LoggerFactory.getLogger(SseJobEventPublisher.class);

    /** Named so the client can listen for exactly this and ignore keep-alives. */
    private static final String EVENT_NAME = "job";

    /** A watcher: its stream, and whether the person who opened it may still read the job. */
    private record Listener(SseEmitter emitter, BooleanSupplier mayStillRead) {}

    private final ConcurrentHashMap<UUID, CopyOnWriteArrayList<Listener>> listeners = new ConcurrentHashMap<>();
    private final ObjectMapper objectMapper;

    public SseJobEventPublisher(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    /**
     * Register an emitter for a job. It is removed on completion, timeout or error.
     *
     * @param mayStillRead asked before each event: a stream outlives the check that opened it by
     *                     up to its timeout, and a person removed from the project meanwhile must
     *                     not be sent the job's later states or its result
     */
    public void register(UUID jobId, SseEmitter emitter, BooleanSupplier mayStillRead) {
        Listener listener = new Listener(emitter, mayStillRead);
        listeners.computeIfAbsent(jobId, id -> new CopyOnWriteArrayList<>()).add(listener);
        emitter.onCompletion(() -> remove(jobId, listener));
        emitter.onTimeout(() -> remove(jobId, listener));
        emitter.onError(ex -> remove(jobId, listener));
    }

    @Override
    public void publish(UUID jobId, Job snapshot) {
        List<Listener> watching = listeners.get(jobId);
        if (watching == null || watching.isEmpty()) {
            return;
        }

        String payload = objectMapper.writeValueAsString(JobDto.from(snapshot, objectMapper));
        for (Listener listener : watching) {
            if (!mayStillRead(jobId, listener)) {
                remove(jobId, listener);
                complete(jobId, listener.emitter());
                continue;
            }
            try {
                listener.emitter().send(SseEmitter.event().name(EVENT_NAME).data(payload));
            } catch (IOException | IllegalStateException ex) {
                // The client went away mid-send. Its loss is recoverable with a GET.
                log.debug("Dropping SSE emitter for job {}", jobId, ex);
                remove(jobId, listener);
            }
        }

        if (snapshot.isTerminal()) {
            closeAll(jobId);
        }
    }

    /** A check that cannot answer closes the stream: the job row is still there to GET. */
    private static boolean mayStillRead(UUID jobId, Listener listener) {
        try {
            return listener.mayStillRead().getAsBoolean();
        } catch (RuntimeException ex) {
            log.debug("Access check failed for a watcher of job {}; closing its stream", jobId, ex);
            return false;
        }
    }

    private void closeAll(UUID jobId) {
        List<Listener> watching = listeners.remove(jobId);
        if (watching == null) {
            return;
        }
        for (Listener listener : watching) {
            complete(jobId, listener.emitter());
        }
    }

    private static void complete(UUID jobId, SseEmitter emitter) {
        try {
            emitter.complete();
        } catch (RuntimeException ex) {
            log.debug("Completing SSE emitter for job {} failed", jobId, ex);
        }
    }

    private void remove(UUID jobId, Listener listener) {
        listeners.computeIfPresent(jobId, (id, list) -> {
            list.remove(listener);
            return list.isEmpty() ? null : list;
        });
    }
}
