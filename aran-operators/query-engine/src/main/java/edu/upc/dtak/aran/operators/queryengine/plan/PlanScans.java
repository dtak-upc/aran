package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import org.apache.calcite.rel.RelNode;
import org.apache.calcite.rel.core.TableScan;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * The relations an optimized plan actually reads, each with the class, dataset and access mode
 * behind it — the {@code scans} field of {@code run-oql} and {@code rewrite-oql} (W-B7).
 *
 * <p>A client asking "which sources did this query read, live or from a copy?" — and "which did it
 * <em>not</em> read, because a join was eliminated?" — used to have one answer: parse view names
 * out of the plan text. A view name is lossy ({@code Names.sqlName} folds every non-identifier
 * character to {@code _}), so this reads each leaf's catalog identity through the same unwrap
 * {@link PlacementDecider} uses, and takes the access mode from exactly the annotation map
 * {@link PlanShape#accessAnnotations} renders into the plan tree — so the list and the tree's
 * {@code access=} chips cannot disagree. {@link PlanShape} itself, and every golden built on it,
 * is untouched.
 *
 * <p>One entry per distinct (view, class, dataset), in first-read order: a rule that pushes a join
 * below a union scans the other side once per branch, and that is still one relation read.
 */
@NullMarked
public final class PlanScans {

    private PlanScans() {
    }

    /**
     * @param view      the relation's name as the SQL names it ({@code u_…} or {@code src_…})
     * @param classIri  the integrated class it is a member of; null for a relation that carries no
     *                  catalog identity
     * @param datasetId the dataset behind it; null for a relation that carries no catalog identity
     * @param access    {@code MATERIALIZED}, {@code FEDERATED} or {@code UNKNOWN} as the plan tree
     *                  annotates it; null when the tree carries no annotation for it
     */
    public record Scan(String view, @Nullable String classIri, @Nullable String datasetId,
                       @Nullable String access) {
        public Map<String, @Nullable Object> toMap() {
            Map<String, @Nullable Object> m = new LinkedHashMap<>();
            m.put("view", view);
            m.put("classIri", classIri);
            m.put("datasetId", datasetId);
            m.put("access", access);
            return m;
        }
    }

    /**
     * @param annotations {@link PlanShape#accessAnnotations}'s map for this plan: view name →
     *        {@code "access=<MODE>"}
     */
    public static List<Scan> of(RelNode optimized, MappingCatalog catalog, Map<String, String> annotations) {
        List<Scan> out = new ArrayList<>();
        collect(optimized, catalog, annotations, out);
        return out;
    }

    /**
     * The datasets these scans read, in first-read order — {@code rewrite-oql}'s {@code
     * leafDatasets}, which a data product's page lists with each one's freshness (UI Tier C1,
     * audit J6-F2).
     */
    public static List<String> leafDatasets(List<Scan> scans) {
        java.util.LinkedHashSet<String> out = new java.util.LinkedHashSet<>();
        for (Scan scan : scans) {
            if (scan.datasetId() != null) {
                out.add(scan.datasetId());
            }
        }
        return List.copyOf(out);
    }

    /** {@link #of} as JSON-ready maps, for the operator payloads. */
    public static List<Map<String, @Nullable Object>> report(List<Scan> scans) {
        return scans.stream().map(Scan::toMap).toList();
    }

    private static void collect(RelNode node, MappingCatalog catalog, Map<String, String> annotations,
                                List<Scan> out) {
        if (node instanceof TableScan scan) {
            Scan s = describe(scan, catalog, annotations);
            if (!out.contains(s)) {
                out.add(s);
            }
            return;
        }
        for (RelNode input : node.getInputs()) {
            collect(input, catalog, annotations, out);
        }
    }

    private static Scan describe(TableScan scan, MappingCatalog catalog, Map<String, String> annotations) {
        List<String> qualified = scan.getTable().getQualifiedName();
        String view = qualified.get(qualified.size() - 1);
        String access = accessOf(annotations.get(view));

        WrapperTable wrapper = scan.getTable().unwrap(WrapperTable.class);
        if (wrapper != null) {
            return new Scan(view, wrapper.cls().iri(), wrapper.source().datasetId(), access);
        }
        SrcTable src = scan.getTable().unwrap(SrcTable.class);
        if (src != null) {
            // An EXPANDED member's plan bottoms out in its dataset's raw relation. The class is the
            // one whose source view this is — found by identity, since WrapperExpansion.probe builds
            // the SrcTable over the catalog's own SourceView; equality is the fallback.
            MappingCatalog.IntegratedClass owner = ownerOf(catalog, src.source());
            return new Scan(view, owner == null ? null : owner.iri(), src.source().datasetId(), access);
        }
        return new Scan(view, null, null, access);
    }

    private static MappingCatalog.@Nullable IntegratedClass ownerOf(MappingCatalog catalog,
                                                                    MappingCatalog.SourceView source) {
        MappingCatalog.IntegratedClass equal = null;
        for (MappingCatalog.IntegratedClass cls : catalog.classes().values()) {
            for (MappingCatalog.SourceView sv : cls.sources()) {
                if (sv == source) {
                    return cls;
                }
                if (equal == null && Objects.equals(sv, source)) {
                    equal = cls;
                }
            }
        }
        return equal;
    }

    private static @Nullable String accessOf(@Nullable String annotation) {
        if (annotation == null) {
            return null;
        }
        return annotation.startsWith("access=") ? annotation.substring("access=".length()) : annotation;
    }
}
