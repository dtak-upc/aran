package edu.upc.dtak.aran.app.config;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.LoggerContext;
import ch.qos.logback.classic.spi.LoggingEvent;
import ch.qos.logback.core.OutputStreamAppender;
import edu.upc.dtak.aran.core.util.RequestTrace;
import java.nio.charset.StandardCharsets;
import java.util.Map;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.slf4j.LoggerFactory;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.boot.logging.LoggingInitializationContext;
import org.springframework.boot.logging.LoggingSystem;
import org.springframework.core.env.MapPropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.env.StandardEnvironment;
import org.springframework.core.io.ClassPathResource;

/**
 * The default plaintext console line carries the request's correlation id, so an id a user quotes
 * from an error finds the request in Aran's own log, not only in the lake's and FREYJA's.
 *
 * <p>Boot's logging system is initialised from the real {@code application.yml} (its default
 * document, with {@code ARAN_LOG_FORMAT} unset) and the console appender's own encoder renders
 * the line, so the test fails if the property is removed or Boot stops honouring it.
 */
class ConsoleLogCorrelationTest {

    private final LoggingSystem loggingSystem = LoggingSystem.get(getClass().getClassLoader());

    @AfterEach
    void resetLogging() {
        // Uninitialised again, so a later Spring context in this JVM configures logging itself.
        loggingSystem.cleanUp();
    }

    @Test
    @DisplayName("A console line written with a correlation id bound carries it in brackets")
    void lineCarriesTheBoundCorrelationId() throws Exception {
        String line = render(Map.of(RequestTrace.CORRELATION_ID_KEY, "corr-7f3a"));

        assertThat(line).contains("[corr-7f3a] ").contains("the message");
    }

    @Test
    @DisplayName("A console line keeps the trace and span ids when a span is bound")
    void lineKeepsTraceAndSpanIds() throws Exception {
        String line = render(Map.of(
                RequestTrace.CORRELATION_ID_KEY, "corr-7f3a", "traceId", "trace-1", "spanId", "span-1"));

        assertThat(line).contains("[corr-7f3a] [trace-1-span-1] ");
    }

    @Test
    @DisplayName("A console line written without a correlation id has no empty brackets")
    void lineWithoutCorrelationIdHasNoBrackets() throws Exception {
        String line = render(Map.of());

        assertThat(line).contains("the message").doesNotContain("[]").doesNotMatch("(?s).*\\[\\s+].*");
    }

    private String render(Map<String, String> mdc) throws Exception {
        var environment = new StandardEnvironment();
        environment.getPropertySources().addFirst(
                new MapPropertySource("plaintext", Map.of("ARAN_LOG_FORMAT", "")));
        for (PropertySource<?> document :
                new YamlPropertySourceLoader().load("application.yml", new ClassPathResource("application.yml"))) {
            // Profile documents (dev, e2e) are not the default deployment's configuration.
            if (document.getProperty("spring.config.activate.on-profile") == null) {
                environment.getPropertySources().addLast(document);
            }
        }

        loggingSystem.cleanUp();
        loggingSystem.beforeInitialize();
        loggingSystem.initialize(new LoggingInitializationContext(environment), null, null);

        var context = (LoggerContext) LoggerFactory.getILoggerFactory();
        Logger logger = context.getLogger(ConsoleLogCorrelationTest.class);
        var appender = (OutputStreamAppender<?>) context.getLogger(Logger.ROOT_LOGGER_NAME).getAppender("CONSOLE");
        assertThat(appender).as("Boot's plaintext console appender").isNotNull();

        var event = new LoggingEvent(Logger.FQCN, logger, Level.INFO, "the message", null, null);
        event.setMDCPropertyMap(mdc);
        @SuppressWarnings("unchecked")
        var encoder = (ch.qos.logback.core.encoder.Encoder<ch.qos.logback.classic.spi.ILoggingEvent>)
                appender.getEncoder();
        return new String(encoder.encode(event), StandardCharsets.UTF_8);
    }
}
