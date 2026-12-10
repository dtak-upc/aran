package edu.upc.dtak.aran.adapter.persistence.listener;

import edu.upc.dtak.aran.adapter.persistence.entity.TenantOwned;
import edu.upc.dtak.aran.core.tenant.TenantContextHolder;
import jakarta.annotation.PostConstruct;
import jakarta.persistence.EntityManagerFactory;
import java.util.UUID;
import org.hibernate.engine.spi.SessionFactoryImplementor;
import org.hibernate.event.service.spi.EventListenerRegistry;
import org.hibernate.event.spi.EventType;
import org.hibernate.event.spi.PreInsertEvent;
import org.hibernate.event.spi.PreInsertEventListener;
import org.hibernate.event.spi.PreLoadEvent;
import org.hibernate.event.spi.PreLoadEventListener;
import org.hibernate.event.spi.PreUpdateEvent;
import org.hibernate.event.spi.PreUpdateEventListener;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

/**
 * A runtime tripwire for a wrong tenant id: while a tenant is bound, loading, inserting or updating
 * a {@link TenantOwned} row of a different tenant throws {@link SecurityException}. With no tenant
 * bound (startup, the refresh scheduler, a test thread) it does nothing.
 *
 * <p>It is not the isolation boundary. That is the tenant predicate each repository query names
 * itself; this only catches a row of the wrong owner that slipped past it.
 *
 * <p>On a load it reads what Hibernate has set by {@code PRE_LOAD}, which is the identifier and
 * nothing else: the instance is created with its id before the hook and filled in after it. So a
 * read is checked only for an entity whose id is its tenant id — today the licence row — and every
 * other entity's tenant id is still null there and passes. Checking the hydrated state instead
 * would be a new refusal on every read path, not a kept one.
 */
@Component
public class TenantMismatchTripwire
        implements PreLoadEventListener, PreInsertEventListener, PreUpdateEventListener {

    private static final Logger log = LoggerFactory.getLogger(TenantMismatchTripwire.class);

    private final EntityManagerFactory entityManagerFactory;

    public TenantMismatchTripwire(EntityManagerFactory entityManagerFactory) {
        this.entityManagerFactory = entityManagerFactory;
    }

    @PostConstruct
    void register() {
        EventListenerRegistry registry = entityManagerFactory.unwrap(SessionFactoryImplementor.class)
                .getServiceRegistry()
                .requireService(EventListenerRegistry.class);
        registry.appendListeners(EventType.PRE_LOAD, this);
        registry.appendListeners(EventType.PRE_INSERT, this);
        registry.appendListeners(EventType.PRE_UPDATE, this);
        log.info("Registered TenantMismatchTripwire on PRE_LOAD, PRE_INSERT and PRE_UPDATE");
    }

    @Override
    public void onPreLoad(PreLoadEvent event) {
        check(event.getEntity(), "LOAD");
    }

    @Override
    public boolean onPreInsert(PreInsertEvent event) {
        check(event.getEntity(), "INSERT");
        return false;
    }

    @Override
    public boolean onPreUpdate(PreUpdateEvent event) {
        check(event.getEntity(), "UPDATE");
        return false;
    }

    void check(Object entity, String action) {
        if (!(entity instanceof TenantOwned owned) || !TenantContextHolder.isBound()) {
            return;
        }
        UUID activeTenantId = TenantContextHolder.require().uuid();
        UUID entityTenantId = owned.getTenantId();
        if (entityTenantId != null && !entityTenantId.equals(activeTenantId)) {
            log.error("CRITICAL SECURITY VIOLATION: Tenant boundary crossing blocked! Active context: {}, Entity: {}, Entity Owner: {}, Action: {}",
                    activeTenantId, entity.getClass().getSimpleName(), entityTenantId, action);
            throw new SecurityException(String.format(
                    "Tenant violation detected! Active Tenant Context (%s) does not match resource owner (%s) during %s of %s",
                    activeTenantId, entityTenantId, action, entity.getClass().getSimpleName()));
        }
    }
}
