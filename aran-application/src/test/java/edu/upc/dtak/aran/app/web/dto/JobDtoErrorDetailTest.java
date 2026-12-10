package edu.upc.dtak.aran.app.web.dto;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.app.web.dto.JobDtos.JobDto;
import edu.upc.dtak.aran.core.domain.Job;
import edu.upc.dtak.aran.core.domain.JobStatus;
import java.time.Instant;
import java.util.Map;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import tools.jackson.databind.ObjectMapper;

/**
 * A job's stored document is its result once it SUCCEEDED and the failure's detail once it
 * FAILED: the two are served apart, so a client that reads {@code result} only after success
 * never mistakes a failure's ids for a result.
 */
@DisplayName("JobDto — a failed job's detail is errorDetail, never result")
class JobDtoErrorDetailTest {

    private static Job job(JobStatus status, String resultJson, String errorCode) {
        Instant now = Instant.now();
        return new Job(UUID.randomUUID(), UUID.randomUUID(), UUID.randomUUID(), "model:compile", status,
                Map.of(), null, null, resultJson, errorCode, errorCode == null ? null : "It failed.",
                null, now, now, now);
    }

    @Test
    @DisplayName("a FAILED job serves its stored document as errorDetail and has no result")
    void failedJob() {
        JobDto dto = JobDto.from(job(JobStatus.FAILED, "{\"datasetId\":\"d-1\",\"classIri\":\"urn:x:A\"}",
                "WRAPPER_STALE"), new ObjectMapper());

        assertThat(dto.result()).isNull();
        assertThat(dto.errorDetail()).containsEntry("datasetId", "d-1").containsEntry("classIri", "urn:x:A");
    }

    @Test
    @DisplayName("a SUCCEEDED job serves its document as result and has no errorDetail")
    void succeededJob() {
        JobDto dto = JobDto.from(job(JobStatus.SUCCEEDED, "{\"draftVersionId\":\"v-1\"}", null),
                new ObjectMapper());

        assertThat(dto.result()).containsEntry("draftVersionId", "v-1");
        assertThat(dto.errorDetail()).isNull();
    }

    @Test
    @DisplayName("a FAILED job with nothing stored has no errorDetail")
    void failedWithoutDetail() {
        assertThat(JobDto.from(job(JobStatus.FAILED, null, "COMPILE_FAILED"), new ObjectMapper()).errorDetail())
                .isNull();
    }
}
