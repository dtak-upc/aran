package edu.upc.dtak.aran.core.domain;

import java.util.Set;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;

import static org.assertj.core.api.Assertions.assertThat;

@DisplayName("CatalogNames.firstFree — the suffix rule both catalogs name tables by")
class CatalogNamesTest {

    private static final String ID = "abcdef0123456789abcdef0123456789";

    @Test
    @DisplayName("an unclaimed base is kept as written")
    void freeBase() {
        assertThat(CatalogNames.firstFree("Sales", ID, Set.of("orders"))).contains("Sales");
    }

    @Test
    @DisplayName("a base claimed under another case takes the eight-character id suffix")
    void claimedIgnoringCase() {
        assertThat(CatalogNames.firstFree("Sales", ID, Set.of("sales"))).contains("Sales_abcdef01");
    }

    @Test
    @DisplayName("a claimed suffix grows one character at a time")
    void suffixGrows() {
        assertThat(CatalogNames.firstFree("Sales", ID, Set.of("sales", "sales_abcdef01", "sales_abcdef012")))
                .contains("Sales_abcdef0123");
    }

    @Test
    @DisplayName("nothing is free once even the whole id collides")
    void exhausted() {
        assertThat(CatalogNames.firstFree("s", "abcdef01", Set.of("s", "s_abcdef01"))).isEmpty();
    }
}
