package edu.upc.dtak.aran.operators.queryengine.fixtures;

import edu.upc.dtak.aran.operators.queryengine.MappingCatalog;

import java.util.List;
import java.util.Map;

/**
 * The running example the planner, harness and operator tests share: Artworks joined to IArtist
 * through hasArtist. Plan goldens and assertions spell these IRIs and view names, so a test whose
 * catalog differs in any of them — another dataset, a profile, an expansion verdict — keeps that
 * catalog to itself.
 */
public final class RunningExample {

    public static final String NS  = "http://www.essi.upc.edu/DTIM/NextiaDI/";
    public static final String SRC = NS + "source/";

    public static final String ARTWORKS   = NS + "integration/Artworks";
    public static final String IARTIST    = NS + "integration/IArtist";
    public static final String P_TITLE    = NS + "integration/title";
    public static final String P_NAME     = NS + "integration/name";
    public static final String HAS_ARTIST = NS + "integration/hasArtist";

    // The join keys over datasets art and artist, which the harness writes.
    public static final String P_AID      = SRC + "art/artist_id";
    public static final String P_ID       = SRC + "artist/id";

    // catalog()'s join keys, over datasets ds1 and ds2.
    public static final String P_DS1_AID  = SRC + "ds1/CMOA/artist_id";
    public static final String P_DS2_ID   = SRC + "ds2/Artist/id";

    private RunningExample() {}

    /** Over {@code ds1} and {@code ds2}, wrappers {@code SELECT 1}: a catalog to plan, not to run. */
    public static MappingCatalog catalog() {
        var artworks = new MappingCatalog.IntegratedClass(ARTWORKS, List.of(
                new MappingCatalog.SourceView("ds1", "SELECT 1",
                        Map.of(P_TITLE, "title", P_DS1_AID, "artist_id"))));
        var iartist = new MappingCatalog.IntegratedClass(IARTIST, List.of(
                new MappingCatalog.SourceView("ds2", "SELECT 1",
                        Map.of(P_DS2_ID, "id", P_NAME, "name"))));
        var join = new MappingCatalog.JoinProperty(HAS_ARTIST, ARTWORKS, IARTIST, P_DS1_AID, P_DS2_ID);
        return new MappingCatalog(
                Map.of(ARTWORKS, artworks, IARTIST, iartist),
                List.of(join), List.of(), "v1");
    }

    /** {@link #joinCatalog(long, long)} with 100 artworks and 10 000 artists. */
    public static MappingCatalog joinCatalog() {
        return joinCatalog(100L, 10_000L);
    }

    /** Over {@code art} and {@code artist}, wrappers {@code SELECT 1}, with these row estimates. */
    public static MappingCatalog joinCatalog(long artworksRows, long iartistRows) {
        var artworks = new MappingCatalog.IntegratedClass(ARTWORKS, List.of(
                new MappingCatalog.SourceView("art", "SELECT 1",
                        Map.of(P_TITLE, "title", P_AID, "artist_id"), artworksRows)));
        var iartist = new MappingCatalog.IntegratedClass(IARTIST, List.of(
                new MappingCatalog.SourceView("artist", "SELECT 1",
                        Map.of(P_ID, "id", P_NAME, "name"), iartistRows)));
        var join = new MappingCatalog.JoinProperty(HAS_ARTIST, ARTWORKS, IARTIST, P_AID, P_ID);
        return new MappingCatalog(Map.of(ARTWORKS, artworks, IARTIST, iartist),
                List.of(join), List.of(), "v1");
    }
}
