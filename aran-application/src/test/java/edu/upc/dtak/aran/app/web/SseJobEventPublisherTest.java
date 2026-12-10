package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobStatus;
import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;
import tools.jackson.databind.ObjectMapper;

@DisplayName("Job event streams — a watcher is asked again before each event")
class SseJobEventPublisherTest {

    /** An emitter that records what it was sent, with no servlet response behind it. */
    private static final class Recording extends SseEmitter {
        final List<SseEventBuilder> sent = new ArrayList<>();
        boolean completed;

        @Override
        public void send(SseEventBuilder builder) {
            sent.add(builder);
        }

        @Override
        public void complete() {
            completed = true;
        }
    }

    private final SseJobEventPublisher publisher = new SseJobEventPublisher(new ObjectMapper());
    private final UUID jobId = UUID.randomUUID();

    private Job job(JobStatus status, String result) {
        return new Job(jobId, UUID.randomUUID(), UUID.randomUUID(), "compile", status, Map.of(), null, 50,
                result, null, null, null, Instant.now(), Instant.now(), null);
    }

    @Test
    @DisplayName("a person removed from the project after opening the stream is sent nothing more, and the stream ends")
    void aWatcherWhoLeftTheProjectGetsNoLaterEvent() {
        Recording member = new Recording();
        Recording removed = new Recording();
        AtomicBoolean stillAMember = new AtomicBoolean(true);
        publisher.register(jobId, member, () -> true);
        publisher.register(jobId, removed, stillAMember::get);

        publisher.publish(jobId, job(JobStatus.RUNNING, null));
        assertThat(removed.sent).as("while a member, the watcher gets the event").hasSize(1);

        stillAMember.set(false);
        publisher.publish(jobId, job(JobStatus.RUNNING, null));
        publisher.publish(jobId, job(JobStatus.SUCCEEDED, "{\"productId\":\"p\"}"));

        assertThat(removed.sent).as("nothing after the removal, the result least of all").hasSize(1);
        assertThat(removed.completed).isTrue();
        assertThat(member.sent).hasSize(3);
        assertThat(member.completed).as("the job is terminal").isTrue();
    }

    @Test
    @DisplayName("a check that cannot answer closes that stream and leaves the others open")
    void aFailingCheckClosesTheStream() {
        Recording unknown = new Recording();
        Recording member = new Recording();
        publisher.register(jobId, unknown, () -> {
            throw new IllegalStateException("the database is away");
        });
        publisher.register(jobId, member, () -> true);

        publisher.publish(jobId, job(JobStatus.RUNNING, null));

        assertThat(unknown.sent).isEmpty();
        assertThat(unknown.completed).isTrue();
        assertThat(member.sent).hasSize(1);
        assertThat(member.completed).isFalse();
    }
}
