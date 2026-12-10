package edu.upc.dtak.aran.core.source.engines;

import edu.upc.dtak.aran.core.domain.RelationalDatabaseRepository;
import edu.upc.dtak.aran.core.source.FederatedScan;
import edu.upc.dtak.aran.core.util.Names;
import java.util.ArrayList;
import java.util.List;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * The attached-catalog read {@link PostgresEngine} and {@link MySqlEngine} share: the credentials
 * in a temporary secret, the database attached {@code READ_ONLY} under the repository's reserved
 * alias, and an expression naming {@code alias."container"."table"}. These statements carry the
 * source's password, so they have one spelling rather than one per engine; the engines differ only
 * in the arguments.
 */
@NullMarked
final class AttachedCatalogScan {

    private AttachedCatalogScan() {}

    /**
     * @param extension    the DuckDB extension, which is also the secret's and the ATTACH's type
     * @param secretPrefix the secret's name before the repository id
     * @param container    the schema of the attached catalog the table lives in
     * @param preSettings  settings the connection runs before the secret
     * @param options      the ATTACH path: connection options in the extension's own grammar, which
     *                     it adds to the secret's fields. Never a credential: DuckDB hands the path
     *                     back through {@code duckdb_databases()} and in connection errors.
     */
    static FederatedScan of(String extension, String secretPrefix, RelationalDatabaseRepository repo,
                            String container, String table, List<String> preSettings,
                            String options) {
        String alias = FederatedScan.attachAlias(repo.id());
        String secret = secretPrefix + repo.id().toString().replace("-", "");
        List<String> connectionSql = new ArrayList<>(preSettings);
        // TEMPORARY is the default today; spelled out because a PERSISTENT
        // secret would write the password under ~/.duckdb.
        connectionSql.add("CREATE OR REPLACE TEMPORARY SECRET " + secret + " (TYPE " + extension
                + ", HOST '" + literal(repo.host()) + '\''
                + ", PORT " + repo.port()
                + ", DATABASE '" + literal(repo.database()) + '\''
                + ", USER '" + literal(repo.username()) + '\''
                + ", PASSWORD '" + literal(repo.password()) + "')");
        connectionSql.add("ATTACH IF NOT EXISTS '" + Names.sqlLiteral(options) + "' AS " + alias
                + " (TYPE " + extension + ", SECRET " + secret + ", READ_ONLY)");
        return FederatedScan.attachedCatalog(extension, alias,
                alias + "." + Names.sqlIdentifier(container) + "." + Names.sqlIdentifier(table),
                connectionSql);
    }

    private static String literal(@Nullable String value) {
        return Names.sqlLiteral(value == null ? "" : value);
    }
}
