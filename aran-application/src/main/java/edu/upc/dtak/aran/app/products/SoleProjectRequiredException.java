package edu.upc.dtak.aran.app.products;

import java.util.List;

/**
 * A JDBC connection or an Iceberg client named no project, and the caller can read none or more
 * than one: choosing among several would be a guess, so the answer lists what the caller can name.
 */
public class SoleProjectRequiredException extends IllegalArgumentException {

    private static final long serialVersionUID = 1L;

    public SoleProjectRequiredException(String noun, List<String> readableHandles) {
        super(readableHandles.isEmpty()
                ? "You can read no project, so there is no " + noun + " to open."
                : "Name a " + noun + ": you can read several projects. "
                        + ProductRegistry.youCanRead(noun, readableHandles));
    }
}
