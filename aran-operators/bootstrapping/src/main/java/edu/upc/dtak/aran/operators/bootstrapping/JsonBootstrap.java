package edu.upc.dtak.aran.operators.bootstrapping;

import com.fasterxml.jackson.core.JsonFactory;
import com.fasterxml.jackson.core.StreamReadFeature;
import com.fasterxml.jackson.core.JsonParser;
import com.fasterxml.jackson.core.JsonToken;
import edu.upc.dtak.aran.core.util.Names;
import org.apache.jena.rdf.model.Model;
import org.apache.jena.rdf.model.ModelFactory;
import org.apache.jena.rdf.model.Resource;
import org.apache.jena.vocabulary.RDF;
import org.apache.jena.vocabulary.RDFS;
import org.apache.jena.vocabulary.XSD;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

import java.io.IOException;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/**
 * Bootstraps a JSON document into an RDFS-typed graph, with wrapper metadata
 * attached so the result is queryable end-to-end.
 *
 * <p>The schema layer follows Flores et al. (2024): each JSON object becomes an
 * {@code rdfs:Class}; each key becomes an {@code rdf:Property}; primitives become
 * datatype properties typed with the matching {@code xsd:*}; arrays become
 * {@code rdfs:ContainerMembershipProperty} typed by the schema of their elements.
 *
 * <p>The wrapper layer ({@link WrapperVocab}) carries — for every class and
 * property generated — enough information for an RML mapping generator (paper
 * Algorithm 10) or a query rewriter to fetch data from the original source.
 * Specifically, each class gets its JSONPath {@code iterator}, and each property
 * gets a {@code sourceRef} relative to the iterator of its domain class.
 *
 * <p>The schema describes every record, not the first one. Describing the first one lost every
 * key record 1 lacked — its data could not be queried and nothing said so — and typed a key
 * {@code xsd:integer} from a first value of {@code 10} while later records held {@code 10.5},
 * which the view's BIGINT cast then rounded. The document is read once with Jackson's streaming
 * parser and folded into one {@link Shape}, so memory follows the schema, not the document: a
 * tree of a file near the upload limit costs several times its size.
 */
@NullMarked
final class JsonBootstrap {

    /**
     * Strict about a key repeated inside one object: DuckDB refuses such a file on every read, so
     * a bootstrap that accepted it produced a class no query could answer.
     */
    private final JsonFactory factory = JsonFactory.builder()
            .enable(StreamReadFeature.STRICT_DUPLICATE_DETECTION).build();

    Model bootstrap(String datasetId, String datasetName, String snapshotId, byte[] bytes) throws IOException {
        Model model = ModelFactory.createDefaultModel();
        Shape root = new Shape(datasetName);
        String rootIterator;
        try (JsonParser p = factory.createParser(bytes)) {
            JsonToken first = p.nextToken();
            if (first == null) {
                throw new IOException("The JSON file is empty: it has no records.");
            }
            if (first == JsonToken.START_ARRAY) {
                // A root array's elements are the records.
                rootIterator = "$[*]";
                while (p.nextToken() != JsonToken.END_ARRAY) {
                    root.merge(p);
                }
            } else {
                // Every root value is a record: one object, or newline-delimited JSON.
                rootIterator = "$";
                do {
                    root.merge(p);
                } while (p.nextToken() != null);
            }
        }
        // A dataset with no class used to come out READY with nothing in it to query.
        if (root.kind == Kind.MIXED) {
            throw new IOException("Some records of the JSON file are objects and others are not, so"
                    + " the file has no one set of fields to describe. Make every record an object.");
        }
        if (root.kind != Kind.OBJECT) {
            throw new IOException("The JSON file has no object records, so it has no fields to"
                    + " describe. Each record must be a JSON object, such as {\"id\": 1}.");
        }

        String classIri = BootstrapEngine.sourceClassIri(datasetId, datasetName);
        Resource rootClass = model.createResource(classIri);
        model.add(rootClass, RDF.type, RDFS.Class);
        model.add(rootClass, RDFS.label, datasetName);
        WrapperVocab.attachClassWrapper(model, rootClass, datasetId, snapshotId, "JSON", rootIterator,
                WrapperVocab.Shape.DOCUMENT);

        processObject(model, root, classIri, datasetId, datasetName, snapshotId, rootIterator);
        return model;
    }

    private void processObject(Model m, Shape obj, String parentClassIri,
                               String datasetId, String pathSoFar, String snapshotId,
                               String parentIterator) {
        Resource parentClass = m.createResource(parentClassIri);
        refuseKeysDifferingOnlyInCase(obj, pathSoFar);
        String primitiveArrayKey = null;   // S4-2: at most one per object, see below
        for (Map.Entry<String, Shape> e : obj.fields.entrySet()) {
            String key = e.getKey();
            Shape value = e.getValue();

            String propIri = SourceGraphs.propertyIri(m, datasetId, pathSoFar, key);
            // A key whose IRI had to take a suffix names its child class by that suffix too, so
            // two colliding keys cannot share one child class; the label and iterator keep the key.
            String fragment = propIri.substring(propIri.lastIndexOf('/') + 1);
            String childSegment = fragment.equals(Names.iriFragment(key)) ? key : fragment;
            Resource prop = m.createResource(propIri);
            m.add(prop, RDF.type, RDF.Property);
            m.add(prop, RDFS.label, key);
            m.add(prop, RDFS.domain, parentClass);

            if (value.kind == Kind.OBJECT) {
                // Nested object → new class. Its iterator extends the parent's.
                String childPath = pathSoFar + "." + childSegment;
                String childIterator = parentIterator + "." + key;
                String childClassIri = BootstrapEngine.sourceClassIri(datasetId, childPath);
                Resource childClass = newChildClass(m, childClassIri, childPath);
                m.add(childClass, RDF.type, RDFS.Class);
                m.add(childClass, RDFS.label, key);
                m.add(prop, RDFS.range, childClass);
                // For the object-property itself, the sourceRef is the relative key.
                m.add(prop, WrapperVocab.SOURCE_REF, key);
                WrapperVocab.attachClassWrapper(m, childClass, datasetId, snapshotId, "JSON", childIterator,
                        WrapperVocab.Shape.DOCUMENT);
                processObject(m, value, childClassIri, datasetId, childPath, snapshotId, childIterator);
            } else if (value.kind == Kind.ARRAY) {
                m.add(prop, RDF.type, RDFS.ContainerMembershipProperty);
                Shape element = value.element();
                if (element.kind != Kind.OBJECT) {
                    // S4-2. An array of primitives becomes an UNNEST lateral on the owning class's
                    // wrapper — one row per element, the documented 1NF choice. TWO of them on one
                    // object are two laterals over the same row, which DuckDB evaluates as a cross
                    // join: a record with 3 tags and 2 colors became 6 rows, and every scalar
                    // column and every COUNT/SUM over the class was multiplied, silently. Refused
                    // here, at bootstrap, until D1's child-class rule gives each array a class of
                    // its own — and not flattened to a LIST column, which D1 forbids because it
                    // would regress the single-array case that works today. The shape is merged
                    // over every record, so two such arrays in two different records of one class
                    // are refused too: the wrapper unnests both on every row.
                    if (primitiveArrayKey != null) {
                        throw new IllegalStateException("object at '" + pathSoFar + "' has two"
                                + " array-of-primitive fields, '" + primitiveArrayKey + "' and '"
                                + key + "': unnesting both would multiply every row by both"
                                + " lengths (a cross join). Aran refuses this shape rather than"
                                + " return multiplied counts. Remove or restructure one of them;"
                                + " arrays of OBJECTS are fine (each becomes its own class).");
                    }
                    primitiveArrayKey = key;
                }
                if (element.kind == Kind.OBJECT) {
                    String childPath = pathSoFar + "." + childSegment;
                    String childIterator = parentIterator + "." + key + "[*]";
                    String childClassIri = BootstrapEngine.sourceClassIri(datasetId, childPath);
                    Resource childClass = newChildClass(m, childClassIri, childPath);
                    m.add(childClass, RDF.type, RDFS.Class);
                    m.add(childClass, RDFS.label, key);
                    m.add(prop, RDFS.range, childClass);
                    m.add(prop, WrapperVocab.SOURCE_REF, key + "[*]");
                    WrapperVocab.attachClassWrapper(m, childClass, datasetId, snapshotId, "JSON", childIterator,
                            WrapperVocab.Shape.DOCUMENT);
                    processObject(m, element, childClassIri, datasetId, childPath, snapshotId, childIterator);
                } else {
                    // Array of primitives: no nested class, just a typed reference. An array that
                    // is only ever empty, null-filled or nested has no element type: text.
                    m.add(prop, RDFS.range, xsdTypeFor(element.kind));
                    m.add(prop, WrapperVocab.SOURCE_REF, key + "[*]");
                }
            } else {
                m.add(prop, RDFS.range, xsdTypeFor(value.kind));
                m.add(prop, WrapperVocab.SOURCE_REF, key);
            }
        }
    }

    /**
     * A class path joins keys with dots, so a key named {@code a.b} and a nested {@code a -> b}
     * give one path. Minted twice, the two objects became one class with two iterators, and
     * its wrapper read neither.
     */
    private static Resource newChildClass(Model m, String classIri, String path) {
        Resource cls = m.createResource(classIri);
        if (m.contains(cls, RDF.type, RDFS.Class)) {
            throw new IllegalStateException("two nested objects give the class path '" + path
                    + "' (a key with a dot in its name beside nested keys of the same names)."
                    + " Aran cannot keep them apart. Rename the key that holds the dot.");
        }
        return cls;
    }

    /**
     * DuckDB compares names without case, so it reads {@code email} and {@code Email} as
     * {@code email} and {@code Email_1}, and a nested {@code x} beside {@code X} fails every
     * query with a duplicate struct field. The wrapper names a key as written, so it read one
     * key's values under the other's name, or nothing at all.
     */
    private static void refuseKeysDifferingOnlyInCase(Shape obj, String path) {
        Map<String, String> byLowerCase = new HashMap<>();
        for (String key : obj.fields.keySet()) {
            String earlier = byLowerCase.putIfAbsent(key.toLowerCase(Locale.ROOT), key);
            if (earlier != null) {
                throw new IllegalStateException("object at '" + path + "' has two keys, '" + earlier
                        + "' and '" + key + "', that differ only in case. DuckDB reads names"
                        + " without case, so a query could not tell them apart. Rename one of them.");
            }
        }
    }

    /**
     * Three keys bootstrap could describe and no wrapper could read, each of which made the whole
     * class fail on every query: an empty key (DuckDB cannot name a column from it), a key that
     * ends in {@code [*]} (the wrapper reads that as an array's path), and a key with a dot that
     * holds an object or an array (a nested path is written with dots, so the child class's
     * iterator named a nested field that does not exist).
     */
    private static void refuseUnreadableKey(String key, JsonToken value, String path) {
        String why;
        if (key.isEmpty()) {
            why = "an empty key, and DuckDB cannot name a column from it";
        } else if (key.endsWith("[*]")) {
            why = "the key '" + key + "'. Aran writes an array's path with a final [*], so the key"
                    + " would be read as an array";
        } else if (key.indexOf('.') >= 0
                && (value == JsonToken.START_OBJECT || value == JsonToken.START_ARRAY)) {
            why = "the key '" + key + "' over an object or an array. Aran writes the path to a nested"
                    + " value with dots, so it could not tell this key from one nested in another";
        } else {
            return;
        }
        throw new IllegalStateException("object at '" + path + "' has " + why + ". Rename the key.");
    }

    private static Resource xsdTypeFor(Kind kind) {
        return switch (kind) {
            case BOOLEAN -> XSD.xboolean;
            case INTEGER -> XSD.integer;
            // Matches ParquetBootstrap/JdbcBootstrap: a non-integral JSON number is a double —
            // xsd:double, not xsd:decimal, whose DECIMAL(38,9) view-body TRY_CAST would silently
            // NULL a value like 1e30 (|x| >= 1e29) or round one with more than 9 fractional digits.
            case DOUBLE -> XSD.xdouble;
            // A key that is only ever null says nothing; text reads every value.
            default -> XSD.xstring;
        };
    }

    private enum Kind { UNKNOWN, BOOLEAN, INTEGER, DOUBLE, STRING, OBJECT, ARRAY, MIXED }

    /**
     * The merged schema of every value seen at one position. {@code UNKNOWN} until a non-null
     * value arrives, because a null says nothing about a type. Two scalars widen (integer with
     * double gives double, any other two different ones give text); objects take the union of
     * their keys in first-seen order; arrays merge every element of every record. An object or
     * an array against a different kind is {@code MIXED}: DuckDB reads such a key as one JSON
     * value, so it is one text column holding the value's JSON text. Keeping the first kind
     * instead recorded an UNNEST or a nested class over a column the reader types JSON, and the
     * whole class failed to read.
     */
    private static final class Shape {
        /**
         * The most keys one class may merge. A document keyed by data (an id or a date per key)
         * merges a new key per record: 20 000 records gave 100 000 triples and a 2 MB wrapper
         * that the schema graph, the model source row and every plan then carried.
         */
        static final int MAX_KEYS = 1000;

        /** The class path, for a refusal's message only. */
        private final String path;
        Kind kind = Kind.UNKNOWN;
        final Map<String, Shape> fields = new LinkedHashMap<>();
        private @Nullable Shape element;

        Shape(String path) {
            this.path = path;
        }

        Shape element() {
            if (element == null) element = new Shape(path);
            return element;
        }

        /** Merges the value at the parser's current token, consuming all of it. */
        void merge(JsonParser p) throws IOException {
            JsonToken t = p.currentToken();
            switch (t) {
                case START_OBJECT -> {
                    if (kind == Kind.UNKNOWN) kind = Kind.OBJECT;
                    if (kind != Kind.OBJECT) {
                        becomeMixed();
                        p.skipChildren();
                        return;
                    }
                    while (p.nextToken() == JsonToken.FIELD_NAME) {
                        String key = p.currentName();
                        JsonToken value = p.nextToken();
                        refuseUnreadableKey(key, value, path);
                        Shape field = fields.get(key);
                        if (field == null) {
                            if (fields.size() == MAX_KEYS) {
                                throw new IllegalStateException("'" + path + "' has more than "
                                        + MAX_KEYS + " different keys across its records. It looks"
                                        + " like a map keyed by data (an id or a date per key),"
                                        + " not a record with named fields, so Aran refuses it."
                                        + " Turn the map into an array of objects.");
                            }
                            field = new Shape(path + "." + key);
                            fields.put(key, field);
                        }
                        field.merge(p);
                    }
                }
                case START_ARRAY -> {
                    if (kind == Kind.UNKNOWN) kind = Kind.ARRAY;
                    if (kind != Kind.ARRAY) {
                        becomeMixed();
                        p.skipChildren();
                        return;
                    }
                    Shape el = element();
                    while (p.nextToken() != JsonToken.END_ARRAY) {
                        el.merge(p);
                    }
                }
                case VALUE_NULL -> { }
                case VALUE_TRUE, VALUE_FALSE -> mergeScalar(Kind.BOOLEAN);
                // An integer that does not fit a long is read by DuckDB as HUGEINT or DOUBLE; typed
                // integer, the view's cast to BIGINT turned it into NULL without a word.
                case VALUE_NUMBER_INT -> mergeScalar(
                        p.getNumberType() == JsonParser.NumberType.BIG_INTEGER ? Kind.DOUBLE : Kind.INTEGER);
                case VALUE_NUMBER_FLOAT -> mergeScalar(Kind.DOUBLE);
                default -> mergeScalar(Kind.STRING);
            }
        }

        private void mergeScalar(Kind scalar) {
            if (kind == Kind.UNKNOWN) {
                kind = scalar;
            } else if (kind == Kind.OBJECT || kind == Kind.ARRAY) {
                becomeMixed();
            } else if (kind == Kind.MIXED || kind == scalar) {
                // nothing to widen
            } else if ((kind == Kind.INTEGER && scalar == Kind.DOUBLE)
                    || (kind == Kind.DOUBLE && scalar == Kind.INTEGER)) {
                kind = Kind.DOUBLE;
            } else {
                kind = Kind.STRING;
            }
        }

        /** Drops what was merged below this position: a MIXED value is never described further. */
        private void becomeMixed() {
            kind = Kind.MIXED;
            fields.clear();
            element = null;
        }
    }
}
