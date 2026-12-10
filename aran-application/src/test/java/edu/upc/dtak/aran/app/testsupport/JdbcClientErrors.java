package edu.upc.dtak.aran.app.testsupport;

import static org.assertj.core.api.Assertions.assertThat;

import java.sql.Connection;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import org.apache.calcite.avatica.AvaticaSqlException;

/** What a real Avatica client shows for a statement the server refuses. */
public final class JdbcClientErrors {

    private JdbcClientErrors() {
    }

    /**
     * Runs a statement the server refuses and checks what the real driver hands the caller: the
     * server's sentence, and nothing from the server's stack — no frame, no class of ours. The
     * error frame used to carry the server exception's full trace, which a client prints.
     *
     * @return what the driver threw, for the caller to read its SQLState and Aran's code
     */
    public static SQLException assertCleanServerError(Connection conn, String sql, String expectedInMessage) {
        Throwable thrown = org.assertj.core.api.Assertions.catchThrowable(() -> {
            try (Statement st = conn.createStatement()) {
                st.executeQuery(sql);
            }
        });
        assertThat(thrown).as("the server refuses: %s", sql).isInstanceOf(SQLException.class);
        StringBuilder text = new StringBuilder();
        List<String> serverTraces = new ArrayList<>();
        for (Throwable t = thrown; t != null; t = t.getCause()) {
            text.append(t).append('\n');
            if (t instanceof AvaticaSqlException avatica) {
                serverTraces.addAll(avatica.getStackTraces());
            }
        }
        serverTraces.forEach(trace -> text.append(trace).append('\n'));
        assertThat(thrown.getMessage()).as("the human sentence survives").contains(expectedInMessage);
        assertThat(serverTraces).as("the error frame carries no server stack trace").isEmpty();
        assertThat(text.toString())
                .as("no server frame and no class of ours reaches the client")
                .doesNotContain("\tat ")
                .doesNotContain("edu.upc.dtak");
        return (SQLException) thrown;
    }

}
