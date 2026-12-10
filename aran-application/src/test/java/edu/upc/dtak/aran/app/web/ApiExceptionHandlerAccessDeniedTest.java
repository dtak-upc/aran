package edu.upc.dtak.aran.app.web;

import edu.upc.dtak.aran.core.service.AccessDeniedException;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RestController;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

/**
 * The core's {@link AccessDeniedException} and Spring Security's answer the same 403 body through
 * the dispatcher. No Spring context, no Docker — {@link ApiExceptionHandler} wired directly as
 * controller advice over a throwaway controller, as in {@code ApiExceptionHandlerMalformedBodyTest}.
 */
@DisplayName("ApiExceptionHandler — access denied")
class ApiExceptionHandlerAccessDeniedTest {

    private static MockMvc mvc;

    @BeforeAll
    static void setUp() {
        mvc = MockMvcBuilders.standaloneSetup(new TestController())
                .setControllerAdvice(new ApiExceptionHandler())
                .build();
    }

    @Test
    @DisplayName("the core's refusal and Spring Security's are one 403 with the exception's message")
    void bothRefusalsAnswerTheSame403() throws Exception {
        String core = mvc.perform(get("/api/test-denied/core"))
                .andExpect(status().isForbidden())
                .andReturn().getResponse().getContentAsString();
        String spring = mvc.perform(get("/api/test-denied/spring"))
                .andExpect(status().isForbidden())
                .andReturn().getResponse().getContentAsString();

        assertThat(core).isEqualTo("{\"detail\":\"not yours\",\"instance\":\"/api/test-denied/core\","
                + "\"status\":403,\"title\":\"Access denied\"}");
        // The instance is the request path, the one field that may differ.
        assertThat(spring).isEqualTo(core.replace("/core", "/spring"));
    }

    @RestController
    static class TestController {
        @GetMapping("/api/test-denied/core")
        String core() {
            throw new AccessDeniedException("not yours");
        }

        @GetMapping("/api/test-denied/spring")
        String spring() {
            throw new org.springframework.security.access.AccessDeniedException("not yours");
        }
    }
}
