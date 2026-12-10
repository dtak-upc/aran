package edu.upc.dtak.aran.app.config;

import io.opentelemetry.sdk.trace.export.SpanExporter;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.boot.autoconfigure.AutoConfigurations;
import org.springframework.boot.micrometer.tracing.opentelemetry.autoconfigure.otlp.OtlpTracingAutoConfiguration;
import org.springframework.boot.test.context.ConfigDataApplicationContextInitializer;
import org.springframework.boot.test.context.runner.ApplicationContextRunner;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * What {@code ARAN_TRACING_ENABLED} does, read through the real {@code application.yml}: Boot's
 * own OTLP auto-configuration creates the span exporter, or does not.
 */
class TraceExportSwitchTest {

    private final ApplicationContextRunner runner = new ApplicationContextRunner()
            .withInitializer(new ConfigDataApplicationContextInitializer())
            .withConfiguration(AutoConfigurations.of(OtlpTracingAutoConfiguration.class));

    @Test
    @DisplayName("no span exporter exists by default")
    void offByDefault() {
        runner.run(context -> assertThat(context).doesNotHaveBean(SpanExporter.class));
    }

    @Test
    @DisplayName("ARAN_TRACING_ENABLED=true creates the OTLP span exporter for ARAN_OTLP_ENDPOINT")
    void onWhenAsked() {
        runner.withSystemProperties("ARAN_TRACING_ENABLED=true",
                        "ARAN_OTLP_ENDPOINT=http://collector.invalid:4318/v1/traces")
                .run(context -> {
                    assertThat(context).hasSingleBean(SpanExporter.class);
                    assertThat(context.getBean(SpanExporter.class).toString())
                            .contains("OtlpHttpSpanExporter", "collector.invalid:4318/v1/traces");
                });
    }
}
