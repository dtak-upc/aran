package edu.upc.dtak.aran.core.testing;

import static org.assertj.core.api.Assertions.assertThat;

import ch.qos.logback.classic.Level;
import ch.qos.logback.classic.Logger;
import ch.qos.logback.classic.spi.ILoggingEvent;
import ch.qos.logback.core.read.ListAppender;
import java.util.List;
import org.jspecify.annotations.Nullable;
import org.slf4j.LoggerFactory;

/**
 * What one class logs while a test body runs, for a test whose subject degrades with a log line
 * instead of an exception and has to prove it said so. Logback must be the SLF4J binding on the
 * test's classpath.
 */
public final class LogCapture {

    private LogCapture() {
    }

    /** The events {@code loggerOf}'s logger passed on while {@code body} ran. */
    public static List<ILoggingEvent> capture(Class<?> loggerOf, Runnable body) {
        return captureAt(loggerOf, null, body);
    }

    /**
     * The same, with the logger at {@code level} for the duration and its own level restored
     * after: Logback filters by level before an event reaches an appender, so capturing what the
     * configuration drops needs the level set, not only the appender attached.
     */
    public static List<ILoggingEvent> capture(Class<?> loggerOf, Level level, Runnable body) {
        return captureAt(loggerOf, level, body);
    }

    private static List<ILoggingEvent> captureAt(Class<?> loggerOf, @Nullable Level level, Runnable body) {
        Logger logger = (Logger) LoggerFactory.getLogger(loggerOf);
        Level previous = logger.getLevel();
        ListAppender<ILoggingEvent> captured = new ListAppender<>();
        captured.start();
        if (level != null) {
            logger.setLevel(level);
        }
        logger.addAppender(captured);
        try {
            body.run();
        } finally {
            logger.detachAppender(captured);
            if (level != null) {
                logger.setLevel(previous);
            }
            captured.stop();
        }
        return captured.list;
    }

    /** Some WARN among {@code events} carries every one of {@code fragments}. */
    public static void assertWarned(List<ILoggingEvent> events, String... fragments) {
        assertThat(events).anySatisfy(event -> {
            assertThat(event.getLevel()).isEqualTo(Level.WARN);
            assertThat(event.getFormattedMessage()).contains(fragments);
        });
    }
}
