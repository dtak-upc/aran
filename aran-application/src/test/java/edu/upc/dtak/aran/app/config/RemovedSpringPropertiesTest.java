package edu.upc.dtak.aran.app.config;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.boot.env.YamlPropertySourceLoader;
import org.springframework.core.env.EnumerablePropertySource;
import org.springframework.core.env.PropertySource;
import org.springframework.core.io.ClassPathResource;

import java.io.InputStream;
import java.net.URL;
import java.util.Enumeration;
import java.util.HashMap;
import java.util.Map;
import java.util.TreeMap;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Spring Boot ignores a property it has removed: the application starts, and the setting does
 * nothing. Boot's own metadata marks such a name with deprecation level {@code error} and names
 * its replacement, so this reads the metadata of every jar on the classpath and fails on any name
 * the application's configuration still sets.
 */
class RemovedSpringPropertiesTest {

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"application.yml", "application-e2e.yml"})
    @DisplayName("no configuration file sets a property Spring Boot has removed")
    void setsNoRemovedProperty(String file) throws Exception {
        Map<String, String> removed = removedProperties();
        assertThat(removed).as("Spring Boot's configuration metadata was read").isNotEmpty();

        Map<String, String> stillSet = new TreeMap<>();
        for (PropertySource<?> source : new YamlPropertySourceLoader().load(file, new ClassPathResource(file))) {
            for (String name : ((EnumerablePropertySource<?>) source).getPropertyNames()) {
                String replacement = removed.get(name);
                if (replacement != null) stillSet.put(name, replacement);
            }
        }

        assertThat(stillSet)
                .as("%s sets properties Spring Boot no longer reads (name -> replacement)", file)
                .isEmpty();
    }

    /** Every property name some jar's metadata marks as removed, with its replacement. */
    private static Map<String, String> removedProperties() throws Exception {
        Map<String, String> removed = new HashMap<>();
        ObjectMapper json = new ObjectMapper();
        ClassLoader loader = RemovedSpringPropertiesTest.class.getClassLoader();
        for (String resource : new String[] {
                "META-INF/spring-configuration-metadata.json",
                "META-INF/additional-spring-configuration-metadata.json"}) {
            Enumeration<URL> urls = loader.getResources(resource);
            while (urls.hasMoreElements()) {
                try (InputStream in = urls.nextElement().openStream()) {
                    for (JsonNode property : json.readTree(in).path("properties")) {
                        JsonNode deprecation = property.path("deprecation");
                        if ("error".equals(deprecation.path("level").asText())) {
                            removed.put(property.path("name").asText(),
                                    deprecation.path("replacement").asText("none"));
                        }
                    }
                }
            }
        }
        return removed;
    }
}
