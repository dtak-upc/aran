package edu.upc.dtak.aran.app.source;

import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.lang.reflect.Proxy;
import java.net.SocketTimeoutException;
import java.sql.Connection;
import java.sql.DatabaseMetaData;
import java.sql.Driver;
import java.sql.DriverManager;
import java.sql.DriverPropertyInfo;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Properties;
import java.util.logging.Logger;

/** JDBC drivers that stand in for a source, so the connection test runs without a server. */
final class StubDrivers {

    private StubDrivers() {
    }

    /**
     * A driver that ignores the URL and hands back a fresh in-memory DuckDB holding one relation,
     * {@code public.users}, recording the properties of every connection it opens. DuckDB has real
     * schemas and real metadata, which a stubbed ResultSet would not.
     */
    static Driver duckDbStandingInForTheSource(List<Properties> seen) {
        return new StandIn() {
            @Override public Connection connect(String url, Properties info) throws SQLException {
                seen.add(info);
                Connection conn = DriverManager.getConnection("jdbc:duckdb:");
                try (Statement s = conn.createStatement()) {
                    s.execute("CREATE SCHEMA public");
                    s.execute("CREATE TABLE public.users (id INTEGER)");
                }
                return conn;
            }
        };
    }

    /**
     * The DuckDB stand-in, except that reading the table list throws what a driver throws when the
     * socket timeout runs out mid-read: the connection itself has already succeeded.
     */
    static Driver tableListTimesOut() {
        Driver real = duckDbStandingInForTheSource(new ArrayList<>());
        return new StandIn() {
            @Override public Connection connect(String url, Properties info) throws SQLException {
                Connection conn = real.connect(url, info);
                DatabaseMetaData meta = (DatabaseMetaData) Proxy.newProxyInstance(
                        getClass().getClassLoader(), new Class<?>[]{DatabaseMetaData.class},
                        (proxy, method, args) -> {
                            if (method.getName().equals("getTables")) {
                                throw new SQLException("An I/O error occurred while sending to the backend.",
                                        "08006", new SocketTimeoutException("Read timed out"));
                            }
                            return invoke(method, conn.getMetaData(), args);
                        });
                return (Connection) Proxy.newProxyInstance(
                        getClass().getClassLoader(), new Class<?>[]{Connection.class},
                        (proxy, method, args) -> method.getName().equals("getMetaData")
                                ? meta : invoke(method, conn, args));
            }
        };
    }

    private static Object invoke(Method method, Object target, Object[] args) throws Throwable {
        try {
            return method.invoke(target, args);
        } catch (InvocationTargetException e) {
            throw e.getCause();
        }
    }

    private abstract static class StandIn implements Driver {
        @Override public boolean acceptsURL(String url) { return true; }
        @Override public DriverPropertyInfo[] getPropertyInfo(String url, Properties info) {
            return new DriverPropertyInfo[0];
        }
        @Override public int getMajorVersion() { return 1; }
        @Override public int getMinorVersion() { return 0; }
        @Override public boolean jdbcCompliant() { return false; }
        @Override public Logger getParentLogger() { return Logger.getLogger("duckdb-stand-in"); }
    }
}
