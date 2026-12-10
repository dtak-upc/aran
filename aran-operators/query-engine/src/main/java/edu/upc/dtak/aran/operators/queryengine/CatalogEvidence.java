package edu.upc.dtak.aran.operators.queryengine;

import edu.upc.dtak.aran.core.domain.ColumnProfile;
import edu.upc.dtak.aran.core.source.HarvestedColumnProfiles;
import edu.upc.dtak.aran.core.util.Names;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;

/**
 * What {@code cube-evidence} reports and the {@code catalog}'s join tier: pure functions of a
 * {@link MappingCatalog}, so the two payloads read their referential edges through one
 * {@link #strongestEdges}.
 */
@NullMarked
final class CatalogEvidence {

    private static final String XSD_NS = "http://www.w3.org/2001/XMLSchema#";
    /** The XSD numeric datatypes {@code cube-evidence} calls a measure candidate — see {@link #isNumericXsd}. */
    private static final Set<String> NUMERIC_XSD = Set.of(
            "decimal", "integer", "int", "long", "short", "byte", "double", "float",
            "negativeInteger", "nonNegativeInteger", "nonPositiveInteger", "positiveInteger",
            "unsignedLong", "unsignedInt", "unsignedShort", "unsignedByte");

    private CatalogEvidence() {}

    /**
     * The evidence a dimensional-modeling wizard needs and the {@code catalog} operation
     * deliberately omits.
     *
     * <p>{@code catalog} is the authoring surface: it reports <em>local names</em> (a join's
     * columns, a class, a property) because that is what a user types into SQL mode, and it says
     * nothing about types, trust tiers or profile statistics. Every one of those is load-bearing
     * for "shape as cube": a measure must be numeric, a dimension link's trust tier decides
     * whether it may be offered unflagged, and hierarchy-level candidates are an NDV comparison.
     * A local name is also not addressable — two classes in different namespaces share one — so
     * this payload carries full IRIs throughout, most importantly on the join-key columns.
     *
     * <p>Read-only and derived entirely from the same cached {@link MappingCatalog} the catalog
     * operation reads: no lake call, no snapshot, no second SPARQL pass.
     */
    static Map<String, Object> cubeEvidence(MappingCatalog cat) {
        List<Map<String, Object>> classes = new ArrayList<>();
        for (MappingCatalog.IntegratedClass ic : cat.classes().values()) {
            List<Map<String, Object>> properties = new ArrayList<>();
            for (String globalIri : ic.globalColumns()) {
                String xsd = agreedRange(ic, globalIri);
                ColumnProfile profile = ic.soleSourceProfile(globalIri);
                Map<String, Object> property = new LinkedHashMap<>();
                property.put("iri", globalIri);
                property.put("name", Names.localName(globalIri));
                property.put("xsd", xsd);
                property.put("numeric", isNumericXsd(xsd));
                property.put("ndv", ndvOf(profile));
                property.put("nullFraction", nullFractionOf(profile));
                properties.add(property);
            }

            // The class's row count is the sum of its sources' profile-derived counts
            // (ProfileStatsSource.estimateRowCount, already folded into SourceView.rowCount at
            // catalog build), and a non-positive sum is "unknown", not a measured zero — the same
            // rowCount > 0 rule WrapperStatistic applies to each member — so it is null here rather
            // than 0.
            long totalRows = ic.sources().stream()
                    .mapToLong(MappingCatalog.SourceView::rowCount)
                    .sum();

            Map<String, Object> cls = new LinkedHashMap<>();
            cls.put("iri", ic.iri());
            cls.put("name", Names.localName(ic.iri()));
            cls.put("rowCount", totalRows > 0 ? totalRows : null);
            cls.put("properties", properties);
            classes.add(cls);
        }
        classes.sort((a, b) -> ((String) a.get("name")).compareToIgnoreCase((String) b.get("name")));

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("classes", classes);
        payload.put("edges", edges(cat));
        return payload;
    }

    /**
     * The catalog's referential edges, tier-tagged and carrying full IRIs, one entry per
     * relationship.
     *
     * <p>Two shaping rules, both about not overstating what the catalog knows:
     *
     * <ul>
     *   <li><b>A composite (multi-column) edge is dropped.</b> This payload's join key is one
     *       column pair, and a single pair of a composite foreign key is not a weaker version of
     *       that key — it is a different, false one, which a wizard would happily generate a join
     *       from. Same reading {@code DeclaredEdgeResolver} applies when it drops a whole harvested
     *       FK rather than a partially-resolved one.</li>
     *   <li><b>One relationship appears once, at its strongest tier.</b> A harvested FK that also
     *       became an accepted join yields both a {@code HYPOTHESIS} and a {@code DECLARED} edge
     *       from {@link MappingCatalog#referentialEdges()}; offering the same link twice at two
     *       trust levels is a UI defect, and {@code Tier}'s ordering is deliberate (HYPOTHESIS
     *       least trusted), so the stronger evidence wins.</li>
     * </ul>
     *
     * <p>{@code propertyIri}/{@code propertyName} are the accepted join's — empty when a
     * {@code DECLARED} edge has no matching {@link MappingCatalog.JoinProperty}. Empty rather than
     * invented: without a join property there is no OQL {@code -[p]->} step to traverse the edge
     * with, and a synthesised name would hide that.
     */
    private static List<Map<String, Object>> edges(MappingCatalog cat) {
        Map<String, MappingCatalog.JoinProperty> byColumns = new HashMap<>();
        for (MappingCatalog.JoinProperty jp : cat.joinProperties()) {
            byColumns.putIfAbsent(
                    edgeKey(jp.leftClass(), jp.leftCol(), jp.rightClass(), jp.rightCol()), jp);
        }

        List<Map<String, Object>> out = new ArrayList<>();
        strongestEdges(cat).forEach((key, edge) -> {
            MappingCatalog.JoinProperty jp = byColumns.get(key);
            Map<String, Object> e = new LinkedHashMap<>();
            e.put("propertyIri", jp != null ? jp.iri() : "");
            e.put("propertyName", jp != null ? Names.localName(jp.iri()) : "");
            e.put("leftClassIri", edge.leftClass());
            e.put("rightClassIri", edge.rightClass());
            e.put("leftColIri", edge.leftCols().get(0));
            e.put("rightColIri", edge.rightCols().get(0));
            e.put("tier", edge.tier().name());
            out.add(e);
        });
        return out;
    }

    /**
     * Every single-column referential edge, one per {@link #edgeKey}, at its strongest tier, in the
     * order each relationship first appears — the shaping rules {@link #edges} documents, kept in
     * one place because two payloads report from it: {@code cube-evidence}'s edges and the
     * {@code catalog}'s per-join-property tier (W-B4). Two copies would let the cube wizard and the
     * workbench disagree about whether the same join is a hypothesis.
     */
    static Map<String, MappingCatalog.ReferentialEdge> strongestEdges(MappingCatalog cat) {
        Map<String, MappingCatalog.ReferentialEdge> byKey = new LinkedHashMap<>();
        for (MappingCatalog.ReferentialEdge edge : cat.referentialEdges()) {
            if (edge.leftCols().size() != 1) {
                continue;
            }
            String key = edgeKey(edge.leftClass(), edge.leftCols().get(0),
                    edge.rightClass(), edge.rightCols().get(0));
            MappingCatalog.ReferentialEdge seen = byKey.get(key);
            if (seen == null || seen.tier().compareTo(edge.tier()) < 0) {
                byKey.put(key, edge);
            }
        }
        return byKey;
    }

    /**
     * A join property's tier edge out of {@link #strongestEdges}: the stronger of the edges under
     * its two orientations ({@link #strongerOf}), or null when neither has one.
     */
    static MappingCatalog.@Nullable ReferentialEdge joinTierEdge(
            MappingCatalog.JoinProperty jp, Map<String, MappingCatalog.ReferentialEdge> strongest) {
        return strongerOf(
                strongest.get(edgeKey(jp.leftClass(), jp.leftCol(), jp.rightClass(), jp.rightCol())),
                strongest.get(edgeKey(jp.rightClass(), jp.rightCol(), jp.leftClass(), jp.leftCol())));
    }

    /**
     * The stronger of a join's two orientations' edges. A declared or verified edge is always
     * oriented from the foreign-key side to the referenced key ({@code DeclaredEdgeResolver}),
     * while a join property is written in whichever order the user aligned it, so the one
     * relationship may sit under either key. A tie keeps {@code forward} — the join's own
     * orientation — so {@code fkClass} follows the way the join is written.
     */
    private static MappingCatalog.@Nullable ReferentialEdge strongerOf(
            MappingCatalog.@Nullable ReferentialEdge forward,
            MappingCatalog.@Nullable ReferentialEdge reverse) {
        if (forward == null) {
            return reverse;
        }
        if (reverse == null) {
            return forward;
        }
        return reverse.tier().compareTo(forward.tier()) > 0 ? reverse : forward;
    }

    private static String edgeKey(String leftClass, String leftCol, String rightClass, String rightCol) {
        return leftClass + " " + leftCol + " -> " + rightClass + " " + rightCol;
    }

    /**
     * The XSD range IRI every source of {@code cls} agrees on for {@code globalIri}, else null.
     *
     * <p>{@code XsdTypes.widenedType}'s fold, in range-IRI space: a source that records no range
     * for the column — including one that does not supply the column at all, and so NULL-pads it —
     * is a disagreement, not an abstention, because absence must never sharpen a type. The answer
     * degrades to null exactly where the widened SQL type degrades to VARCHAR, so a property this
     * payload calls numeric is one the {@code int_} view really does hand back as a number.
     */
    private static @Nullable String agreedRange(MappingCatalog.IntegratedClass cls, String globalIri) {
        String agreed = null;
        for (MappingCatalog.SourceView sv : cls.sources()) {
            String range = sv.columnTypes().get(globalIri);
            if (range == null) {
                return null;
            }
            if (agreed == null) {
                agreed = range;
            } else if (!agreed.equals(range)) {
                return null;
            }
        }
        return agreed;
    }

    /**
     * Whether an XSD range IRI is a numeric datatype — the "tick this as a measure" test.
     *
     * <p>The reference is {@code XsdTypes.fromXsd}, and this predicate is deliberately the wider
     * of the two: it counts the {@code unsigned*} and {@code *negativeInteger} ranges that
     * {@code XsdTypes} folds to VARCHAR for want of a DuckDB type to widen them into. Those are
     * numeric in XSD, and this payload answers a modeling question ("is this a candidate
     * measure?"), not a physical one. Every range {@code XsdTypes} maps to a numeric
     * {@code SqlTypeName} must stay true here.
     */
    private static boolean isNumericXsd(@Nullable String xsdIri) {
        if (xsdIri == null) {
            return false;
        }
        String local = xsdIri.startsWith(XSD_NS) ? xsdIri.substring(XSD_NS.length()) : xsdIri;
        return NUMERIC_XSD.contains(local);
    }

    /**
     * Exact NDV, or null. {@code cardinality <= 0} is what an all-NULL or never-profiled column
     * reports — "no evidence", not "zero distinct values" — and is dropped like a missing profile,
     * same rule and reason as {@code ProfileBackedTable.columnNdv}.
     */
    private static @Nullable Long ndvOf(@Nullable ColumnProfile profile) {
        return profile == null || profile.cardinality() <= 0 ? null : profile.cardinality();
    }

    /**
     * Null fraction, or null — with one screen {@code ProfileBackedTable.columnNullFraction}
     * does not apply: a {@code HARVESTED} profile's {@code incompleteness} is {@code
     * pg_stats.null_frac} where the catalog had one and a default 0.0 where it had none (a column
     * {@code ANALYZE} never sampled, an engine whose harvest reads no NULL fraction), and the row
     * does not say which. The planner may cost off that default; a wizard may not show it, since
     * a zero there reads as evidence the column is complete. The harvest's NDV, which
     * {@link #ndvOf} still takes, carries no such ambiguity.
     */
    private static @Nullable Double nullFractionOf(@Nullable ColumnProfile profile) {
        if (profile == null || HarvestedColumnProfiles.SUBJECT.equals(profile.subject())) {
            return null;
        }
        return profile.incompleteness();
    }
}
