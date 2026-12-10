package edu.upc.dtak.aran.operators.bootstrapping;

import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDFS;
import org.apache.jena.vocabulary.XSD;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * {@code Names.iriFragment} maps every character outside {@code [A-Za-z0-9._-]} to {@code _}, so
 * two column names can give one IRI. Each column of a class must still be its own property, or
 * the wrapper projects two columns under one alias and the class loses one of them.
 */
class PropertyIriCollisionTest {

    private static final String DS = "ds-1";
    private static final String NAME = "people";

    /** sourceRef → property IRI, for the properties of the dataset's root class. */
    private static Map<String, String> iriBySourceRef(Model m, String classPath) {
        Resource cls = m.createResource(BootstrapEngine.sourceClassIri(DS, classPath));
        Map<String, String> out = new LinkedHashMap<>();
        m.listSubjectsWithProperty(RDFS.domain, cls).forEach(p -> out.put(
                p.getProperty(WrapperVocab.SOURCE_REF).getString(), p.getURI()));
        return out;
    }

    private static String iri(String path, String fragment) {
        return BootstrapEngine.SOURCE_NS + DS + "/" + path + "/" + fragment;
    }

    @Test
    @DisplayName("three Cyrillic headers of one length are three properties, and the wrapper returns all three")
    void cyrillicHeaders(@TempDir Path dir) throws Exception {
        String csv = "Город,Улица,Номер\nBarcelona,Rambla,1\n";
        Model m = new CsvBootstrap().bootstrap(DS, NAME, "snap-1", csv.getBytes(StandardCharsets.UTF_8));

        assertThat(iriBySourceRef(m, NAME)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "Город", iri(NAME, "_____"),
                "Улица", iri(NAME, "______2"),
                "Номер", iri(NAME, "______3")));
        Path file = Files.writeString(dir.resolve("c.csv"), csv, StandardCharsets.UTF_8);
        assertThat(CsvBootstrapTest.runWrapper(m, file, "CSV")).singleElement()
                .satisfies(row -> assertThat(row).containsExactlyInAnyOrder("Barcelona", "Rambla", "1"));
    }

    @Test
    @DisplayName("'a b', 'a_b' and 'a_b_2' take the first free suffix in column order")
    void firstFreeSuffix() throws Exception {
        Model m = new CsvBootstrap().bootstrap(DS, NAME, "snap-1",
                "a b,a_b,a_b_2\n1,2,3\n".getBytes(StandardCharsets.UTF_8));

        assertThat(iriBySourceRef(m, NAME)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "a b", iri(NAME, "a_b"),
                "a_b", iri(NAME, "a_b_2"),
                "a_b_2", iri(NAME, "a_b_2_2")));
        // The label stays the column's own name.
        assertThat(m.createResource(iri(NAME, "a_b_2")).getProperty(RDFS.label).getString())
                .isEqualTo("a_b");
    }

    @Test
    @DisplayName("columns that do not collide keep exactly the IRIs they always had")
    void noCollisionNoChange() throws Exception {
        Model m = new CsvBootstrap().bootstrap(DS, NAME, "snap-1",
                "id,Price (EUR),first name\n1,2,3\n".getBytes(StandardCharsets.UTF_8));

        assertThat(iriBySourceRef(m, NAME)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "id", BootstrapEngine.sourcePropertyIri(DS, NAME, "id"),
                "Price (EUR)", BootstrapEngine.sourcePropertyIri(DS, NAME, "Price (EUR)"),
                "first name", BootstrapEngine.sourcePropertyIri(DS, NAME, "first name")));
    }

    @Test
    @DisplayName("a second column with the same name in one class is refused, naming the column and the dataset")
    void sameNameTwiceIsRefused() {
        Model m = ModelFactory.createDefaultModel();
        Resource cls = SourceGraphs.flatSourceClass(m, DS, NAME, "snap-1", "PARQUET", "row");
        SourceGraphs.sourceProperty(m, cls, DS, NAME, "price", XSD.xstring);

        assertThatThrownBy(() -> SourceGraphs.sourceProperty(m, cls, DS, NAME, "price", XSD.xstring))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("'price'")
                .hasMessageContaining(NAME);
    }

    @Test
    @DisplayName("JSON keys that give one fragment are distinct properties, and the wrapper returns each")
    void jsonKeys(@TempDir Path dir) throws Exception {
        String json = "[{\"a b\":1,\"a_b\":2,\"a_b_2\":3}]";
        Model m = new JsonBootstrap().bootstrap(DS, NAME, "snap-1", json.getBytes(StandardCharsets.UTF_8));

        assertThat(iriBySourceRef(m, NAME)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "a b", iri(NAME, "a_b"),
                "a_b", iri(NAME, "a_b_2"),
                "a_b_2", iri(NAME, "a_b_2_2")));
        Path file = Files.writeString(dir.resolve("k.json"), json, StandardCharsets.UTF_8);
        assertThat(CsvBootstrapTest.runWrapper(m, file, "JSON")).singleElement()
                .satisfies(row -> assertThat(row).containsExactlyInAnyOrder("1", "2", "3"));
    }

    @Test
    @DisplayName("JSON objects under colliding keys become two child classes, each labelled and iterated by its key")
    void jsonChildClasses() throws Exception {
        String json = "{\"x y\":{\"p\":1},\"x_y\":{\"q\":2}}";
        Model m = new JsonBootstrap().bootstrap(DS, NAME, "snap-1", json.getBytes(StandardCharsets.UTF_8));

        Resource first = m.createResource(BootstrapEngine.sourceClassIri(DS, NAME + ".x_y"));
        Resource second = m.createResource(BootstrapEngine.sourceClassIri(DS, NAME + ".x_y_2"));
        assertThat(first.getProperty(RDFS.label).getString()).isEqualTo("x y");
        assertThat(first.getProperty(WrapperVocab.ITERATOR).getString()).isEqualTo("$.x y");
        assertThat(second.getProperty(RDFS.label).getString()).isEqualTo("x_y");
        assertThat(second.getProperty(WrapperVocab.ITERATOR).getString()).isEqualTo("$.x_y");
        assertThat(iriBySourceRef(m, NAME + ".x_y")).containsOnlyKeys("p");
        assertThat(iriBySourceRef(m, NAME + ".x_y_2")).containsOnlyKeys("q");
        assertThat(List.of(first, second)).allSatisfy(c ->
                assertThat(m.contains(c, WrapperVocab.SHAPE, (org.apache.jena.rdf.model.RDFNode) null)).isTrue());
    }

    @Test
    @DisplayName("identifiers that differ only in case are one identifier to DuckDB: 'A b' then 'a_b' gives A_b and a_b_2")
    void caseInsensitiveCollision(@TempDir Path dir) throws Exception {
        String csv = "A b,a_b\n1,2\n";
        Model m = new CsvBootstrap().bootstrap(DS, NAME, "snap-1", csv.getBytes(StandardCharsets.UTF_8));

        assertThat(iriBySourceRef(m, NAME)).containsExactlyInAnyOrderEntriesOf(Map.of(
                "A b", iri(NAME, "A_b"),
                "a_b", iri(NAME, "a_b_2")));
        Path file = Files.writeString(dir.resolve("ci.csv"), csv, StandardCharsets.UTF_8);
        assertThat(CsvBootstrapTest.runWrapper(m, file, "CSV")).singleElement()
                .satisfies(row -> assertThat(row).containsExactlyInAnyOrder("1", "2"));
    }

    @Test
    @DisplayName("two JSON keys of one object that differ only in case are refused, naming both and the object")
    void jsonKeysDifferingOnlyInCase() {
        assertThatThrownBy(() -> new JsonBootstrap().bootstrap(DS, NAME, "snap-1",
                "[{\"email\":\"a\"},{\"Email\":\"b\"}]".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("'email'").hasMessageContaining("'Email'")
                .hasMessageContaining("'" + NAME + "'");
    }

    @Test
    @DisplayName("nested JSON keys that differ only in case are refused, naming the nested object")
    void nestedJsonKeysDifferingOnlyInCase() {
        assertThatThrownBy(() -> new JsonBootstrap().bootstrap(DS, NAME, "snap-1",
                "[{\"a\":{\"x\":1}},{\"a\":{\"X\":2}}]".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("'x'").hasMessageContaining("'X'")
                .hasMessageContaining("'" + NAME + ".a'");
    }

    @Test
    @DisplayName("a key named 'a.b' over an object is refused, beside a nested a -> b or alone")
    void jsonClassPathCollision() {
        assertThatThrownBy(() -> new JsonBootstrap().bootstrap(DS, NAME, "snap-1",
                "{\"a.b\":{\"x\":1},\"a\":{\"b\":{\"y\":2}}}".getBytes(StandardCharsets.UTF_8)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("the key 'a.b' over an object or an array")
                .hasMessageContaining("Rename the key");
    }
}
