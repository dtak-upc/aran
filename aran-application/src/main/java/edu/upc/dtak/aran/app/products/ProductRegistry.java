package edu.upc.dtak.aran.app.products;

import edu.upc.dtak.aran.core.domain.ProductCatalog;
import edu.upc.dtak.aran.core.identity.AuthenticatedUser;
import edu.upc.dtak.aran.core.service.ResourceNotFoundException;
import java.util.List;
import java.util.UUID;
import java.util.stream.Collectors;
import org.jspecify.annotations.NullMarked;
import org.jspecify.annotations.Nullable;

/**
 * The questions the JDBC tree and the Iceberg catalog ask of the project and data-product
 * subsystems: which projects may this caller open, under which handle, and what are a project's
 * products as SQL tables?
 *
 * <p>A seam rather than a direct call on {@code DataProductService}, because neither surface needs
 * that service's lifecycle — create, materialize, stale-mark, preview — and taking the whole of it
 * would make every JDBC or Iceberg test stand up a job runner and a lake client to read a list.
 */
@NullMarked
public interface ProductRegistry {

    /** A project the caller can read, under the handle a client names it by. */
    record ReadableProject(UUID id, String handle) {
    }

    /** The projects the caller can read, each under its handle, ordered by handle. */
    List<ReadableProject> readableProjects(AuthenticatedUser caller);

    /** The project's products, named and ordered by {@link ProductCatalog}. */
    ProductCatalog catalogFor(AuthenticatedUser caller, UUID projectId);

    /**
     * The project a JDBC catalog or an Iceberg warehouse names: the one under {@code handle}, or,
     * when the client named none, the only project the caller can read.
     *
     * @param noun what the door calls a project — {@code catalog} or {@code warehouse} — for the
     *             sentences
     * @throws ResourceNotFoundException     when {@code handle} names no project the caller can
     *                                       read, in the same words whether it exists or not
     * @throws SoleProjectRequiredException  when no handle was named and the caller can read no
     *                                       project, or several
     */
    default ReadableProject resolve(AuthenticatedUser caller, @Nullable String handle, String noun) {
        List<ReadableProject> readable = readableProjects(caller);
        if (handle == null || handle.isBlank()) {
            if (readable.size() == 1) {
                return readable.get(0);
            }
            throw new SoleProjectRequiredException(noun, handlesOf(readable));
        }
        String wanted = handle.trim();
        return readable.stream()
                .filter(p -> p.handle().equalsIgnoreCase(wanted))
                .findFirst()
                .orElseThrow(() -> new ResourceNotFoundException(capitalised(noun) + " '" + wanted
                        + "' does not exist. " + youCanRead(noun, handlesOf(readable))));
    }

    /** "Catalogs you can read: a, b." — or that there are none. */
    static String youCanRead(String noun, List<String> handles) {
        return handles.isEmpty()
                ? "You can read no project."
                : capitalised(noun) + "s you can read: " + String.join(", ", handles) + ".";
    }

    private static List<String> handlesOf(List<ReadableProject> readable) {
        return readable.stream().map(ReadableProject::handle).collect(Collectors.toList());
    }

    private static String capitalised(String noun) {
        return Character.toUpperCase(noun.charAt(0)) + noun.substring(1);
    }
}
