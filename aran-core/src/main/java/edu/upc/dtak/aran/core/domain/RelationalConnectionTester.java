package edu.upc.dtak.aran.core.domain;

import edu.upc.dtak.aran.core.service.DataRepositoryService.ConnectionTestResult;

/**
 * Dials a relational repository and says whether it answered: the driver load, the connect, the
 * schema check and the table count. A port so that the JDBC it takes stays out of the core; the
 * screen of the target and the handling of a masked credential stay with the caller.
 */
public interface RelationalConnectionTester {
    ConnectionTestResult test(RelationalDatabaseRepository repository);
}
