package edu.upc.dtak.aran.app.web;

import io.swagger.v3.oas.annotations.Operation;
import io.swagger.v3.oas.annotations.tags.Tag;
import edu.upc.dtak.aran.app.identity.CurrentUserResolver;
import edu.upc.dtak.aran.core.domain.DeploymentSettings;
import edu.upc.dtak.aran.core.service.AccessDeniedException;
import edu.upc.dtak.aran.core.service.DeploymentSettingsService;
import org.jspecify.annotations.NullMarked;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RestController;

/**
 * What this deployment turns on (UI audit J7-F15) — the read-only Deployment block on the owner's
 * System page: cubes, Singer taps, physical placement, the wrapper-output cache and the licensing
 * mode, each with the property that sets it.
 *
 * <p>Owner-gated beside {@link SystemStatusController}, for the same reason: it describes the
 * deployment to the person who reports on it, and is nobody else's business. Nothing here is a
 * secret, but a tap list and cache budgets are operational detail a member has no use for.
 */
@Tag(name = "Organization")
@RestController
@RequestMapping("/api/tenant/admin/deployment")
@NullMarked
public class DeploymentController {

    private final DeploymentSettingsService deployment;
    private final CurrentUserResolver currentUser;

    public DeploymentController(DeploymentSettingsService deployment, CurrentUserResolver currentUser) {
        this.deployment = deployment;
        this.currentUser = currentUser;
    }

    @Operation(operationId = "getDeploymentSettings")
    @GetMapping
    public DeploymentSettings settings() {
        if (!currentUser.require().canAdministerTenant()) {
            throw new AccessDeniedException("only an organization owner can view the deployment's settings");
        }
        return deployment.settings();
    }
}
