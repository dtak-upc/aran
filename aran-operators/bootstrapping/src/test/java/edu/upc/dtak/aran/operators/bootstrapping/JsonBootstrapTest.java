package edu.upc.dtak.aran.operators.bootstrapping;

import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.rdf.model.Statement;
import org.apache.jena.vocabulary.RDFS;
import org.apache.jena.vocabulary.XSD;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * A JSON source's classes describe every record, not the first one: a key the first record lacks
 * is still a column, and a type is widened over every value the key holds.
 */
class JsonBootstrapTest {

    private static final String DS = "ds-1";
    private static final String NAME = "people";

    private static Model bootstrap(String json) throws Exception {
        return new JsonBootstrap().bootstrap(DS, NAME, "snap-1", json.getBytes(StandardCharsets.UTF_8));
    }

    /** The {@code rdfs:range} of {@code key} on the class at {@code path}, or null when absent. */
    private static String range(Model m, String path, String key) {
        Statement range = m.createResource(BootstrapEngine.sourcePropertyIri(DS, path, key))
                .getProperty(RDFS.range);
        return range == null ? null : range.getResource().getURI();
    }

    private static boolean isClass(Model m, String path) {
        return m.contains(m.createResource(BootstrapEngine.sourceClassIri(DS, path)), WrapperVocab.ITERATOR);
    }

    @Test
    @DisplayName("a key missing from the first record is a property")
    void keyMissingFromRecordOne() throws Exception {
        Model m = bootstrap("[{\"id\":1},{\"id\":2,\"email\":\"a@b\"}]");
        assertThat(range(m, NAME, "email")).isEqualTo(XSD.xstring.getURI());
    }

    @Test
    @DisplayName("an integer then a decimal is typed xsd:double")
    void integerThenDecimal() throws Exception {
        Model m = bootstrap("[{\"price\":10},{\"price\":10.5}]");
        assertThat(range(m, NAME, "price")).isEqualTo(XSD.xdouble.getURI());
    }

    @Test
    @DisplayName("a null says nothing about a type; a key that is only ever null is text")
    void nulls() throws Exception {
        Model m = bootstrap("[{\"s\":null,\"i\":null,\"n\":null},{\"s\":\"x\",\"i\":3,\"n\":null}]");
        assertThat(range(m, NAME, "s")).isEqualTo(XSD.xstring.getURI());
        assertThat(range(m, NAME, "i")).isEqualTo(XSD.integer.getURI());
        assertThat(range(m, NAME, "n")).isEqualTo(XSD.xstring.getURI());
    }

    @Test
    @DisplayName("two different scalar types other than integer and double give text")
    void mixedScalars() throws Exception {
        Model m = bootstrap("[{\"v\":true},{\"v\":1}]");
        assertThat(range(m, NAME, "v")).isEqualTo(XSD.xstring.getURI());
    }

    @Test
    @DisplayName("an array of objects describes every element: the second element's extra key is a property")
    void arrayOfObjectsUnion() throws Exception {
        Model m = bootstrap("{\"tags\":[{\"name\":\"a\"},{\"name\":\"b\",\"count\":2}]}");
        assertThat(range(m, NAME + ".tags", "name")).isEqualTo(XSD.xstring.getURI());
        assertThat(range(m, NAME + ".tags", "count")).isEqualTo(XSD.integer.getURI());
    }

    @Test
    @DisplayName("a nested object that appears only in record 2 is a class")
    void nestedObjectOnlyInRecordTwo() throws Exception {
        Model m = bootstrap("[{\"id\":1},{\"id\":2,\"address\":{\"city\":\"Bcn\"}}]");
        assertThat(isClass(m, NAME + ".address")).isTrue();
        assertThat(range(m, NAME + ".address", "city")).isEqualTo(XSD.xstring.getURI());
    }

    @Test
    @DisplayName("an object and a scalar under one key: one text property, no nested class")
    void objectAgainstScalar() throws Exception {
        Model m = bootstrap("[{\"a\":null},{\"a\":1},{\"a\":{\"b\":2}}]");
        assertThat(range(m, NAME, "a")).isEqualTo(XSD.xstring.getURI());
        assertThat(isClass(m, NAME + ".a")).isFalse();
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {
            "[{\"id\":1},{\"id\":2,\"author\":[\"x\",\"y\"]},{\"id\":3,\"author\":\"z\"}]",
            "[{\"id\":1},{\"id\":2,\"author\":\"z\"},{\"id\":3,\"author\":[\"x\",\"y\"]}]",
            "[{\"id\":1},{\"id\":2,\"author\":{\"n\":\"x\"}},{\"id\":3,\"author\":[{\"n\":\"y\"}]}]"})
    @DisplayName("end to end: a key that is a list in some records and not in others is one text column")
    void endToEndMixedKinds(String json, @TempDir Path dir) throws Exception {
        Model m = bootstrap(json);
        Resource author = m.createResource(BootstrapEngine.sourcePropertyIri(DS, NAME, "author"));
        assertThat(range(m, NAME, "author")).isEqualTo(XSD.xstring.getURI());
        assertThat(author.getProperty(WrapperVocab.SOURCE_REF).getString()).isEqualTo("author");
        assertThat(m.listSubjectsWithProperty(WrapperVocab.ITERATOR).toList()).hasSize(1);
        Path file = Files.writeString(dir.resolve("mixed.json"), json, StandardCharsets.UTF_8);

        List<List<String>> rows = CsvBootstrapTest.runWrapper(m, file, "JSON");

        // Every record, once: no UNNEST multiplies or drops one.
        assertThat(rows).extracting(row -> row.contains("1") ? "1" : row.contains("2") ? "2" : "3")
                .containsExactlyInAnyOrder("1", "2", "3");
        assertThat(rows).anySatisfy(row -> assertThat(row).contains("1").containsNull());
    }

    @Test
    @DisplayName("newline-delimited JSON: every line is a record, and the iterator stays '$'")
    void newlineDelimited() throws Exception {
        Model m = bootstrap("{\"id\":1}\n{\"id\":2,\"name\":\"x\"}\n");
        Resource cls = m.createResource(BootstrapEngine.sourceClassIri(DS, NAME));
        assertThat(cls.getProperty(WrapperVocab.ITERATOR).getString()).isEqualTo("$");
        assertThat(range(m, NAME, "id")).isEqualTo(XSD.integer.getURI());
        assertThat(range(m, NAME, "name")).isEqualTo(XSD.xstring.getURI());
    }

    @Test
    @DisplayName("two primitive arrays in two different records of one class are refused")
    void twoPrimitiveArraysAcrossRecords() {
        assertThatThrownBy(() -> bootstrap("[{\"tags\":[\"a\"]},{\"colors\":[\"red\"]}]"))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("array-of-primitive")
                .hasMessageContaining("'tags'")
                .hasMessageContaining("'colors'");
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"[]", "[1,2]", "[null,null]", "[[1],[2]]", "\"text\"", "1\n2\n"})
    @DisplayName("a file with no object records is refused instead of giving a dataset with no class")
    void nothingToDescribe(String json) {
        assertThatThrownBy(() -> bootstrap(json))
                .isInstanceOf(java.io.IOException.class)
                .hasMessageContaining("no object records");
    }

    @ParameterizedTest(name = "[{index}]")
    @ValueSource(strings = {"", "  \n\t "})
    @DisplayName("an empty file is refused")
    void emptyFile(String json) {
        assertThatThrownBy(() -> bootstrap(json))
                .isInstanceOf(java.io.IOException.class)
                .hasMessage("The JSON file is empty: it has no records.");
    }

    @ParameterizedTest(name = "{0}")
    @ValueSource(strings = {"[{\"a\":1},2]", "[2,{\"a\":1}]", "{\"a\":1}\n[1]\n"})
    @DisplayName("records that are objects beside records that are not: refused, where the reader would give one JSON column")
    void objectAndNonObjectRecords(String json) {
        assertThatThrownBy(() -> bootstrap(json))
                .isInstanceOf(java.io.IOException.class)
                .hasMessageContaining("Make every record an object");
    }

    @Test
    @DisplayName("end to end: a key added by record 2 is read for record 2 and NULL for record 1")
    void endToEndAddedKey(@TempDir Path dir) throws Exception {
        String json = "[{\"id\":1},{\"id\":2,\"email\":\"b@x\"}]";
        Model m = bootstrap(json);
        Path file = Files.writeString(dir.resolve("p.json"), json, StandardCharsets.UTF_8);

        List<List<String>> rows = CsvBootstrapTest.runWrapper(m, file, "JSON");

        assertThat(rows).hasSize(2);
        assertThat(rows).anySatisfy(row -> assertThat(row).containsExactlyInAnyOrder("1", null));
        assertThat(rows).anySatisfy(row -> assertThat(row).containsExactlyInAnyOrder("2", "b@x"));
    }

    @Test
    @DisplayName("end to end: keys present only in the first records of a long file stay columns, not one MAP")
    void endToEndSparseKeys(@TempDir Path dir) throws Exception {
        // 12 keys in the first 100 of 30 000 records: under DuckDB's field-appearance threshold,
        // so the reader's own inference turns the whole record into one MAP column, and every
        // wrapper naming a key fails to bind.
        StringBuilder json = new StringBuilder("[");
        for (int i = 0; i < 30_000; i++) {
            if (i > 0) json.append(',');
            json.append("{\"id\":").append(i);
            if (i < 100) {
                for (int k = 0; k < 12; k++) json.append(",\"opt").append(k).append("\":\"v").append(i).append('"');
            }
            json.append('}');
        }
        json.append(']');
        Model m = bootstrap(json.toString());
        Path file = Files.writeString(dir.resolve("sparse.json"), json, StandardCharsets.UTF_8);

        List<List<String>> rows = CsvBootstrapTest.runWrapper(m, file, "JSON");

        assertThat(rows).hasSize(30_000);
        assertThat(rows).filteredOn(row -> row.contains("v0")).singleElement()
                .satisfies(row -> assertThat(row).hasSize(13).contains("0"));
        assertThat(rows).filteredOn(row -> row.contains("29999")).singleElement()
                .satisfies(row -> assertThat(row).containsOnlyOnce("29999").containsNull());
    }

    @ParameterizedTest(name = "{0} is refused at bootstrap")
    @DisplayName("a key whose class no query could read is refused, with the reason, instead of bootstrapping")
    @ValueSource(strings = {
            // DuckDB cannot name a column from an empty key.
            "[{\"\":1,\"x\":2}]",
            "[{\"id\":1,\"o\":{\"\":1,\"y\":2}}]",
            // A nested value's path is written with dots, so a dotted key over an object or an
            // array would be read as a nested a, then b.
            "[{\"id\":1,\"a.b\":{\"x\":1}}]",
            "[{\"id\":1,\"l.m\":[{\"x\":1}]}]",
            // An array's path ends in [*].
            "[{\"x[*]\":1,\"y\":2}]",
    })
    void unreadableKeysAreRefused(String json) {
        assertThatThrownBy(() -> bootstrap(json))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("Rename the key");
    }

    @Test
    @DisplayName("a key repeated inside one object is refused: DuckDB refuses the file on every read")
    void duplicateKeyInOneObjectIsRefused() {
        assertThatThrownBy(() -> bootstrap("[{\"a\":1,\"a\":2}]"))
                .isInstanceOf(java.io.IOException.class)
                .hasMessageContaining("Duplicate field 'a'");
    }

    @Test
    @DisplayName("an integer too large for BIGINT types its column double, not integer: the BIGINT cast made it NULL")
    void integerBeyondBigintIsDouble() throws Exception {
        Model m = bootstrap("[{\"id\":1,\"v\":99999999999999999999},{\"id\":2,\"v\":5}]");
        assertThat(range(m, NAME, "v")).isEqualTo(XSD.xdouble.getURI());
        assertThat(range(m, NAME, "id")).isEqualTo(XSD.integer.getURI());
    }

    private static String recordsWithDistinctKeys(int keys) {
        StringBuilder json = new StringBuilder("[");
        for (int i = 0; i < keys; i++) {
            if (i > 0) json.append(',');
            json.append("{\"id\":1,\"a\":{\"k").append(i).append("\":1}}");
        }
        return json.append(']').toString();
    }

    @Test
    @DisplayName("a class whose records hold more than 1000 distinct keys is refused as a map keyed by data")
    void keyCap() throws Exception {
        assertThat(isClass(bootstrap(recordsWithDistinctKeys(1000)), NAME + ".a")).isTrue();
        assertThatThrownBy(() -> bootstrap(recordsWithDistinctKeys(1001)))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("'" + NAME + ".a'")
                .hasMessageContaining("1000")
                .hasMessageContaining("map keyed by data");
    }
}
