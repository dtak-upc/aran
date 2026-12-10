package edu.upc.dtak.aran.core.domain;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/** The name a JDBC catalog, an Iceberg warehouse and the SDK give a project. */
class ProjectHandlesTest {

    private static final UUID TENANT = UUID.randomUUID();
    private static final Instant T0 = Instant.parse("2026-01-01T00:00:00Z");

    private static Project project(String name, int minute) {
        return new Project(UUID.randomUUID(), TENANT, name, "", UUID.randomUUID(),
                T0.plusSeconds(60L * minute));
    }

    @Test
    @DisplayName("a handle is the name in lower case with every other character an underscore")
    void normalisation() {
        assertThat(ProjectHandles.normalise("Sales 2024")).isEqualTo("sales_2024");
        assertThat(ProjectHandles.normalise("  Données: été  ")).isEqualTo("donn_es___t_");
        assertThat(ProjectHandles.normalise("a-b.c/d")).isEqualTo("a_b_c_d");
        assertThat(ProjectHandles.normalise("snake_case_ok")).isEqualTo("snake_case_ok");
    }

    @Test
    @DisplayName("odd names still give a usable identifier: a digit start, punctuation only, a schema name")
    void oddNames() {
        assertThat(ProjectHandles.normalise("2024 budget")).isEqualTo("p_2024_budget");
        assertThat(ProjectHandles.normalise("!!!")).isEqualTo("project");
        assertThat(ProjectHandles.normalise("___")).isEqualTo("project");
        assertThat(ProjectHandles.normalise("Graph")).isEqualTo("p_graph");
        assertThat(ProjectHandles.normalise("PRODUCTS")).isEqualTo("p_products");
        assertThat(ProjectHandles.normalise("sources")).isEqualTo("p_sources");
        // Only the whole name is reserved; a name that contains one is itself.
        assertThat(ProjectHandles.normalise("graph work")).isEqualTo("graph_work");
    }

    @Test
    @DisplayName("a handle is at most 63 characters, its collision suffix included")
    void length() {
        String longName = "x".repeat(100);
        ProjectHandles handles = ProjectHandles.of(List.of(
                project(longName, 0), project(longName.toUpperCase(), 1)));
        List<String> all = new ArrayList<>();
        handles.projectOf("x".repeat(63)).ifPresent(id -> all.add(handles.handleOf(id)));
        handles.projectOf("x".repeat(61) + "_2").ifPresent(id -> all.add(handles.handleOf(id)));

        assertThat(all).hasSize(2).allSatisfy(h -> assertThat(h).hasSizeLessThanOrEqualTo(63));
    }

    @Test
    @DisplayName("two projects of one name each get a handle of their own: the earlier keeps the name, the later takes _2")
    void sameName() {
        Project earlier = project("Sales", 0);
        Project later = project("Sales", 3);

        ProjectHandles handles = ProjectHandles.of(List.of(later, earlier));

        assertThat(handles.handleOf(earlier.id())).isEqualTo("sales");
        assertThat(handles.handleOf(later.id())).isEqualTo("sales_2");
        assertThat(handles.projectOf("sales")).contains(earlier.id());
        assertThat(handles.projectOf("SALES_2")).contains(later.id());
    }

    @Test
    @DisplayName("names that normalise alike take _2, _3 in creation order, whatever order they arrive in")
    void collisions() {
        Project first = project("Sales 2024", 0);
        Project second = project("sales_2024", 5);
        Project third = project("SALES-2024", 9);

        ProjectHandles handles = ProjectHandles.of(List.of(third, first, second));

        assertThat(handles.handleOf(first.id())).isEqualTo("sales_2024");
        assertThat(handles.handleOf(second.id())).isEqualTo("sales_2024_2");
        assertThat(handles.handleOf(third.id())).isEqualTo("sales_2024_3");
    }

    @Test
    @DisplayName("a later project whose own name is an earlier suffixed handle steps past it")
    void suffixClaimedByAName() {
        Project a = project("a", 0);
        Project upperA = project("A", 1);
        Project literal = project("a_2", 2);

        ProjectHandles handles = ProjectHandles.of(List.of(a, upperA, literal));

        assertThat(handles.handleOf(upperA.id())).isEqualTo("a_2");
        assertThat(handles.handleOf(literal.id())).isEqualTo("a_2_2");
    }

    @Test
    @DisplayName("a project's handle does not change when a later project is created")
    void stableUnderGrowth() {
        Project first = project("Research", 0);
        String before = ProjectHandles.of(List.of(first)).handleOf(first.id());

        String after = ProjectHandles.of(List.of(first, project("research", 3))).handleOf(first.id());

        assertThat(after).isEqualTo(before).isEqualTo("research");
    }

    @Test
    @DisplayName("lookup by handle ignores case, and an unknown handle or project is not guessed at")
    void lookup() {
        Project p = project("Clinic", 0);
        ProjectHandles handles = ProjectHandles.of(List.of(p));

        assertThat(handles.projectOf("CLINIC")).contains(p.id());
        assertThat(handles.projectOf("clinic_2")).isEmpty();
        assertThatThrownBy(() -> handles.handleOf(UUID.randomUUID()))
                .isInstanceOf(IllegalArgumentException.class);
    }
}
