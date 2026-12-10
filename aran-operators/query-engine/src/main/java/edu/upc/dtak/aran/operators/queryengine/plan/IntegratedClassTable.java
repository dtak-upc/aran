package edu.upc.dtak.aran.operators.queryengine.plan;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;
import org.apache.calcite.DataContext;
import org.apache.calcite.linq4j.Enumerable;
import org.apache.calcite.rel.type.RelDataType;
import org.apache.calcite.rel.type.RelDataTypeFactory;
import org.apache.calcite.schema.ScannableTable;
import org.apache.calcite.schema.impl.AbstractTable;

/**
 * Calcite {@link org.apache.calcite.schema.Table} for one integrated class.
 *
 * Column names are the global property IRIs (same as the {@code int_} view column names in
 * DuckDB, which are always IRI strings quoted with {@code "}). Column types come from
 * {@link XsdTypes#widenedType}, which folds every source's recorded {@code rdfs:range} across
 * the whole class and falls back to VARCHAR on a missing or disagreeing range; every column
 * stays nullable regardless of type, since a union member NULL- (or typed-NULL-) pads any
 * property it does not itself supply.
 *
 * <p>Only the enforced-constraint probe reads this table: it plans each constraint as a
 * {@code SELECT} over {@code int_<Class>}, so the parsed predicate's ordinals index this row
 * type. No query plan scans it — {@link OqlPlanner} unfolds a class into its {@code u_} members,
 * each carrying its own statistic ({@link WrapperTable}) — so it offers the metadata layer
 * nothing: Calcite's unknown statistic, no profile evidence, no pulled-up predicates.
 */
final class IntegratedClassTable extends AbstractTable implements ScannableTable {

    private final MappingCatalog.IntegratedClass cls;

    IntegratedClassTable(MappingCatalog.IntegratedClass cls) {
        this.cls = cls;
    }

    @Override
    public RelDataType getRowType(RelDataTypeFactory typeFactory) {
        return WrapperTable.rowType(cls, typeFactory);
    }

    @Override
    public Enumerable<Object[]> scan(DataContext root) {
        throw new UnsupportedOperationException("Not executed by Calcite");
    }
}
