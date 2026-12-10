package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import ch.qos.logback.classic.Level;
import edu.upc.dtak.aran.core.testing.LogCapture;
import java.util.UUID;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

/**
 * A path or query value that does not convert is the caller's mistake: 404 for a path, 400 for a
 * query parameter, never the catch-all's 500 and its ERROR stack trace. Spring's own binding,
 * through the real dispatcher, over a throwaway controller.
 */
@DisplayName("ApiExceptionHandler — malformed path and query values")
class ApiExceptionHandlerParameterTest {

    private static MockMvc mvc;

    @BeforeAll
    static void setUp() {
        mvc = MockMvcBuilders.standaloneSetup(new TestController())
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    @Test
    @DisplayName("a path id that is not a UUID answers 404 in the not-found body, logged below ERROR")
    void malformedPathIdIs404() throws Exception {
        var events = LogCapture.capture(ApiExceptionHandler.class, Level.DEBUG, () -> {
            try {
                mvc.perform(get("/api/things/not-a-uuid"))
                        .andExpect(status().isNotFound())
                        .andExpect(jsonPath("$.status").value(404))
                        .andExpect(jsonPath("$.title").value("Resource not found"))
                        .andExpect(jsonPath("$.detail").value(
                                "Nothing exists at this address: 'thingId' is not an id (a UUID)."));
            } catch (Exception e) {
                throw new AssertionError(e);
            }
        });

        assertThat(events).isNotEmpty().allSatisfy(e -> assertThat(e.getLevel()).isEqualTo(Level.DEBUG));
    }

    @Test
    @DisplayName("a query number that is not a number answers 400 naming the parameter and the kind")
    void malformedQueryNumberIs400() throws Exception {
        mvc.perform(get("/api/things").param("limit", "ten"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.title").value("Invalid request"))
                .andExpect(jsonPath("$.detail").value("Parameter 'limit' must be a whole number."));
    }

    @Test
    @DisplayName("a query id that is not a UUID answers 400 and does not echo the value")
    void malformedQueryIdIs400() throws Exception {
        mvc.perform(get("/api/things").param("ownerId", "<script>"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value("Parameter 'ownerId' must be an id (a UUID)."));
    }

    @Test
    @DisplayName("a missing required query parameter is already a 400 that names it")
    void missingRequiredParameterIs400() throws Exception {
        mvc.perform(get("/api/things/search"))
                .andExpect(status().isBadRequest())
                .andExpect(jsonPath("$.detail").value(org.hamcrest.Matchers.containsString("'q'")));
    }

    @Test
    @DisplayName("well-formed values reach the controller")
    void wellFormedValuesPass() throws Exception {
        mvc.perform(get("/api/things/" + UUID.randomUUID())).andExpect(status().isOk());
        mvc.perform(get("/api/things").param("limit", "5")).andExpect(status().isOk());
    }

    @RestController
    static class TestController {
        @GetMapping("/api/things/{thingId}")
        String one(@PathVariable UUID thingId) {
            return "ok";
        }

        @GetMapping("/api/things")
        String list(@RequestParam(required = false) Integer limit,
                    @RequestParam(required = false) UUID ownerId) {
            return "ok";
        }

        @GetMapping("/api/things/search")
        String search(@RequestParam String q) {
            return "ok";
        }
    }
}
