package edu.upc.dtak.aran.app.web;

import static org.assertj.core.api.Assertions.assertThat;

import edu.upc.dtak.aran.core.domain.DeploymentSettings;
import edu.upc.dtak.aran.core.service.DeploymentSettingsService;
import edu.upc.dtak.aran.core.source.SingerTapCatalog;
import edu.upc.dtak.aran.operators.queryengine.PlacementConfig;
import edu.upc.dtak.aran.operators.queryengine.WrapperOutputCache;
import java.io.InputStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Parameter;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Value;
import org.yaml.snakeyaml.Yaml;

/**
 * The Deployment block (UI audit J7-F15) must describe the deployment that is running.
 * {@link DeploymentSettingsService} reads in aran-core what the query engine binds in its own
 * module — which core cannot see — so a default changed on one side alone would have the System
 * page report a value the engine is not using. These pin the two to each other, and every
 * environment variable the page names to the one {@code application.yml} actually binds.
 */
@DisplayName("Deployment settings agree with the code that consumes them")
class DeploymentSettingsDefaultsTest {

    private static final Pattern PLACEHOLDER = Pattern.compile("^\\$\\{([^:}]+)(?::([^}]*))?}$");

    /** property → default, from every {@code @Value("${property:default}")} on a constructor's parameters. */
    private static Map<String, String> valueDefaults(Class<?> type) {
        Map<String, String> defaults = new HashMap<>();
        for (Constructor<?> constructor : type.getConstructors()) {
            for (Parameter parameter : constructor.getParameters()) {
                Value value = parameter.getAnnotation(Value.class);
                if (value == null) {
                    continue;
                }
                Matcher m = PLACEHOLDER.matcher(value.value());
                if (m.matches()) {
                    defaults.put(m.group(1), m.group(2));
                }
            }
        }
        return defaults;
    }

    @Test
    @DisplayName("placement and wrapper-cache defaults are the ones the query engine binds")
    void defaultsMatchTheEngine() {
        Map<String, String> ours = valueDefaults(DeploymentSettingsService.class);
        Map<String, String> engine = new HashMap<>();
        engine.putAll(valueDefaults(PlacementConfig.class));
        engine.putAll(valueDefaults(WrapperOutputCache.class));

        for (String property : List.of(
                "aran.query.placement.enabled",
                "aran.query.placement.live-lambda",
                "aran.query.placement.local-lambda",
                "aran.query.placement.stale-grace-factor",
                "aran.query.wrapper-cache.max-bytes")) {
            assertThat(ours).as("DeploymentSettingsService reads %s", property).containsKey(property);
            assertThat(ours.get(property)).as("default of %s", property).isEqualTo(engine.get(property));
        }
        // The cube flag's default is MeController's (which tells the SPA) and CubeController's
        // condition (off unless "true"); the licensing default is DatabaseLicensingConfig's
        // matchIfMissing.
        assertThat(ours.get("aran.cubes.enabled")).isEqualTo(valueDefaults(MeController.class).get("aran.cubes.enabled"));
        assertThat(ours.get("aran.licensing.mode")).isEqualTo("database");
    }

    @Test
    @DisplayName("every environment variable the page names is the one application.yml binds to that property")
    void envNamesMatchApplicationYml() throws Exception {
        Map<String, Object> yml;
        try (InputStream in = getClass().getResourceAsStream("/application.yml")) {
            assertThat(in).as("application.yml on the test classpath").isNotNull();
            // The first document is the default profile; the later ones are profile overrides.
            @SuppressWarnings("unchecked")
            Map<String, Object> first = (Map<String, Object>) new Yaml().loadAll(in).iterator().next();
            yml = first;
        }
        DeploymentSettings settings = new DeploymentSettingsService(
                "database", false, SingerTapCatalog.empty(), true, 25.0, 1.0, 2.0, 1L).settings();

        for (DeploymentSettings.Setting<?> setting : List.of(
                settings.licensingMode(), settings.cubes(), settings.placement(),
                settings.placementLiveLambda(), settings.placementLocalLambda(),
                settings.placementStaleGraceFactor(), settings.wrapperCacheMaxBytes())) {
            Object bound = at(yml, setting.property());
            assertThat(bound).as("application.yml sets %s", setting.property()).isInstanceOf(String.class);
            Matcher m = PLACEHOLDER.matcher((String) bound);
            assertThat(m.matches()).as("%s is bound to an environment variable", setting.property()).isTrue();
            assertThat(m.group(1)).as("environment variable of %s", setting.property()).isEqualTo(setting.env());
        }
        // The taps are a YAML list: there is no variable to name, and the page says so.
        assertThat(at(yml, settings.singerTaps().property())).isInstanceOf(List.class);
        assertThat(settings.singerTaps().env()).isNull();
    }

    @SuppressWarnings("unchecked")
    private static Object at(Map<String, Object> yml, String dotted) {
        Object node = yml;
        for (String key : dotted.split("\\.")) {
            assertThat(node).as("a mapping above %s", key).isInstanceOf(Map.class);
            node = ((Map<String, Object>) node).get(key);
        }
        return node;
    }
}
