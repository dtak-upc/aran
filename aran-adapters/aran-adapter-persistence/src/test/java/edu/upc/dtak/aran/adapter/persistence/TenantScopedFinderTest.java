package edu.upc.dtak.aran.adapter.persistence;

import com.tngtech.archunit.base.DescribedPredicate;
import com.tngtech.archunit.core.domain.AccessTarget;
import com.tngtech.archunit.core.domain.JavaAccess;
import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import edu.upc.dtak.aran.adapter.persistence.entity.JobEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ProjectEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.ProjectMemberEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.TenantEntity;
import edu.upc.dtak.aran.adapter.persistence.entity.TenantOwned;
import edu.upc.dtak.aran.adapter.persistence.entity.UserEntity;
import jakarta.persistence.Entity;
import jakarta.persistence.EntityManager;
import jakarta.persistence.Table;
import java.lang.reflect.Method;
import java.lang.reflect.Modifier;
import java.sql.Connection;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.EnumSet;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import java.util.stream.Collectors;
import java.util.stream.Stream;
import javax.sql.DataSource;
import org.hibernate.SharedSessionContract;
import org.hibernate.query.QueryProducer;
import org.junit.jupiter.api.BeforeAll;
import org.junit.jupiter.api.DisplayName;
import org.junit.jupiter.api.Test;
import org.springframework.data.jpa.repository.NativeQuery;
import org.springframework.data.jpa.repository.Query;
import org.springframework.data.repository.Repository;
import org.springframework.data.repository.core.support.AbstractRepositoryMetadata;
import org.springframework.data.repository.query.Param;
import org.springframework.data.repository.query.parser.Part;
import org.springframework.data.repository.query.parser.PartTree;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * Makes an unscoped finder unshippable. The tenant predicate a query names itself is the whole
 * tenant boundary in this adapter — nothing behind it narrows a query that forgets it — so every
 * way of writing a query that could forget it is checked here, without a database:
 *
 * <ul>
 *   <li>every entity is classified: tenant-owned through its own column ({@link TenantOwned}),
 *       tenant-scoped through a parent, or not tenant data at all;</li>
 *   <li>every query method a tenant-scoped repository declares names the tenant — a derived
 *       query by an equality or {@code In} on a {@code TenantId} property path in every
 *       {@code Or} branch, an {@code @Query} or {@code @NativeQuery} by tying every
 *       tenant-scoped entity or table it declares to a {@code :tenantId} parameter — and so does
 *       any such query, on any repository, whose text names a tenant-scoped entity or table;</li>
 *   <li>no adapter calls an inherited by-id or whole-table method ({@code findById},
 *       {@code findAll}, {@code count}, {@code deleteById}, …) on a tenant-scoped repository;</li>
 *   <li>only the audited adapters write their own JPQL or SQL or load a row by id past a
 *       repository — through a JPA or Hibernate session, or through JDBC.</li>
 * </ul>
 *
 * <p>Each exception is an allowlist entry with its reason, and an entry that no longer matches
 * anything fails too, so the list cannot outlive what it excuses.
 *
 * <p>The query-text rule is textual, not a parse. Each declared alias of a tenant-owned entity
 * needs its own {@code alias.tenantId = :tenantId}, and a project-member alias its link to a tied
 * project alias, which catches a join scoped on one side only and a {@code <>}; it does not see an
 * {@code OR} that undoes that term, nor one alias name reused in two scopes. The raw-query
 * adapters' JPQL and SQL is not inspected at all: they were read by hand, and this test only stops
 * a new class from joining them. A query added inside one of them is a reviewer's to check.
 */
@DisplayName("Tenant-scoped finders — every query names its tenant")
class TenantScopedFinderTest {

    /**
     * No {@code tenant_id} of their own; each reaches it through the parent named, by equating its
     * link (a property in JPQL, a column in SQL) with the id of a parent alias that is itself tied.
     */
    private static final Map<Class<?>, Parent> SCOPED_THROUGH_PARENT = Map.of(
            ProjectMemberEntity.class, new Parent(ProjectEntity.class, "projectId", "project_id",
                    "a visibility row reaches its tenant through project.tenant_id"));

    private record Parent(Class<?> entity, String linkProperty, String linkColumn, String reason) {}

    private static final Map<Class<?>, String> NOT_TENANT_DATA = Map.of(
            UserEntity.class, "a person's account, which exists before and across any tenant",
            TenantEntity.class, "defines the tenants themselves");

    /** Query methods that deliberately name no tenant, keyed {@code Repository#method}. */
    private static final Map<String, String> UNSCOPED_QUERIES = Map.ofEntries(
            Map.entry("JobJpaRepository#failNonTerminal",
                    "the startup orphan sweep runs before any tenant is bound and must reach every tenant"),
            Map.entry("JobJpaRepository#findLiveCreatedBefore",
                    "the deadline sweep runs on a scheduler thread with no tenant bound and must reach every tenant"),
            Map.entry("DataProductJpaRepository#failMaterializing",
                    "the startup sweep's product half, for the same reason"),
            Map.entry("DatasetJpaRepository#failPending",
                    "the startup sweep's dataset half: a dataset no live job can finish, in any tenant"),
            Map.entry("IntegrationRunJpaRepository#failRunning",
                    "the startup sweep's integration-run half: a compile no thread is running, in any tenant"),
            Map.entry("DataProductJpaRepository#tenantIdsWithVirtualProducts",
                    "startup enumerates the tenants whose products it then re-records one tenant at a time"),
            Map.entry("DatasetRefreshJpaRepository#lockDue",
                    "the scheduler claims due rows across the installation; each row's tenant scopes its job"),
            Map.entry("ApiTokenJpaRepository#findByTokenHash",
                    "authentication: the token is what establishes the tenant"),
            Map.entry("MembershipJpaRepository#findByUserId",
                    "tenant resolution: a user's membership is what establishes the tenant"),
            Map.entry("UserJpaRepository#existsMemberWithLastSeen",
                    "the first-run probe asks whether any member anywhere has signed in, before anyone has"));

    /** Inherited repository calls that are tenant-safe for a reason the call site shows. */
    private static final Map<String, String> UNSCOPED_CALLS = Map.of(
            "JpaApiTokenRepository#touch -> ApiTokenJpaRepository.findById",
            "stamps the token authentication just resolved by its hash; the id is that lookup's",
            "JpaPendingDatasetVersionRepository#save -> DatasetPendingVersionJpaRepository.findById",
            "looks for another tenant's row under the same key only to refuse the write",
            "JpaTenantRepository#deleteMembership -> MembershipJpaRepository.deleteById",
            "the port deletes a membership its caller resolved by id; the port takes no tenant",
            "DatabaseLicenseProvider#findFor -> LicenseJpaRepository.findById",
            "a licence's primary key is its tenant id, so a by-id read is a by-tenant read");

    /** Adapters that write their own JPQL or SQL; each was read to bind {@code :tenantId}. */
    private static final Map<String, String> RAW_QUERY_ADAPTERS = Map.of(
            "JpaAuditAdapter", "the activity search binds :tenantId first and adds only filters",
            "JpaNamedObjectRepository", "each projection binds :tenantId on every tenant-owned alias",
            "JpaSnapshotReferenceRepository", "every branch of the union binds :tenantId",
            "JpaStorageSampleRepository", "both reads bind the tenant id the port takes",
            "JpaUsageCounter", "both sums bind the tenant id the port takes",
            "JpaUsageEventRepository", "every aggregate binds the tenant id the port takes");

    /**
     * Inherited methods that read or delete by id or over the whole table. The entity-carrying
     * writes ({@code save}, {@code delete(entity)}, {@code deleteAll(entities)}) stay allowed: the
     * entity they carry was built with, or loaded under, its tenant.
     */
    private static final Set<String> UNSCOPED_INHERITED = Set.of(
            "findById", "findAll", "findAllById", "existsById", "count", "deleteById",
            "deleteAllById", "deleteAllByIdInBatch", "getById", "getOne", "getReferenceById",
            "findOne", "findBy", "exists");

    /** Inherited methods that are unscoped only in their no-argument form. */
    private static final Set<String> UNSCOPED_WITHOUT_ARGUMENTS = Set.of("deleteAll", "deleteAllInBatch");

    /** JPA's entity manager and Hibernate's sessions, whose query API is wider than JPA's. */
    private static final List<Class<?>> SESSION_TYPES =
            List.of(EntityManager.class, SharedSessionContract.class, QueryProducer.class);

    /**
     * The session calls that are not a query of the caller's own: each carries an entity built
     * with, or loaded under, its tenant, or no row at all. Listing these rather than the query
     * methods is what catches Hibernate's own ({@code createSelectionQuery}, {@code get},
     * {@code byId}, {@code doWork}, …), which a list of JPA's names let through.
     */
    private static final Set<String> SESSION_CALLS_WITHOUT_A_QUERY = Set.of(
            "persist", "merge", "remove", "refresh", "flush", "clear", "detach", "contains", "unwrap",
            "getTransaction");

    /** JDBC skips the session altogether: Spring's templates and clients, a data source, a connection. */
    private static final String SPRING_JDBC = "org.springframework.jdbc";
    private static final List<Class<?>> JDBC_TYPES = List.of(DataSource.class, Connection.class);

    private static final Pattern LAMBDA = Pattern.compile("^lambda\\$(.+)\\$\\d+$");

    /** The derived-query operators that bind a tenant parameter; {@code Not}, {@code IsNull}, … do not. */
    private static final Set<Part.Type> TENANT_BINDING = EnumSet.of(Part.Type.SIMPLE_PROPERTY, Part.Type.IN);

    /** Words that can follow an entity or table name where an alias would otherwise stand. */
    private static final Set<String> NOT_AN_ALIAS = Set.of(
            "where", "set", "join", "inner", "left", "right", "full", "outer", "cross", "natural",
            "on", "using", "order", "group", "having", "limit", "offset", "union", "for", "values",
            "select", "returning", "and", "or");

    private static JavaClasses classes;
    private static List<Class<?>> entities;
    private static Set<Class<?>> tenantScoped;

    @BeforeAll
    static void importAdapter() {
        classes = new ClassFileImporter()
                .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                .importPackages("edu.upc.dtak.aran.adapter.persistence");
        entities = classes.stream()
                .filter(c -> c.isAnnotatedWith(Entity.class))
                .map(JavaClass::reflect)
                .collect(Collectors.toList());
        tenantScoped = entities.stream()
                .filter(e -> TenantOwned.class.isAssignableFrom(e) || SCOPED_THROUGH_PARENT.containsKey(e))
                .collect(Collectors.toSet());
    }

    @Test
    @DisplayName("every entity with a tenantId is TenantOwned, and every other entity is classified")
    void everyEntityIsClassified() {
        assertThat(entities).as("the import found the adapter's entities").hasSizeGreaterThan(10);
        List<String> problems = new ArrayList<>();
        for (Class<?> entity : entities) {
            boolean owned = TenantOwned.class.isAssignableFrom(entity);
            if (hasTenantIdField(entity) && !owned) {
                problems.add(entity.getSimpleName() + " has a tenantId field but is not TenantOwned");
            }
            if (!owned && !SCOPED_THROUGH_PARENT.containsKey(entity) && !NOT_TENANT_DATA.containsKey(entity)) {
                problems.add(entity.getSimpleName() + " is neither TenantOwned nor classified here");
            }
        }
        assertThat(problems).isEmpty();
    }

    @Test
    @DisplayName("every query a tenant-scoped repository declares names the tenant")
    void everyQueryNamesTheTenant() {
        List<Class<?>> repositories = classes.stream()
                .filter(c -> c.isInterface() && c.isAssignableTo(Repository.class))
                .map(JavaClass::reflect)
                .toList();
        assertThat(repositories).as("the import found the adapter's repositories").hasSizeGreaterThan(10);

        List<Pattern> tenantMarkers = tenantMarkers();
        List<String> unscoped = new ArrayList<>();
        Set<String> excused = new HashSet<>();
        for (Class<?> repository : repositories) {
            Class<?> domainType = AbstractRepositoryMetadata.getMetadata(repository).getDomainType();
            for (Method method : repository.getDeclaredMethods()) {
                if (method.isDefault() || method.isSynthetic() || Modifier.isStatic(method.getModifiers())) {
                    continue;
                }
                QueryText query = queryText(method);
                boolean mustNameTenant = tenantScoped.contains(domainType)
                        || (query != null && namesAny(query.text(), tenantMarkers));
                if (!mustNameTenant || namesTenant(method, query, domainType)) {
                    continue;
                }
                String key = repository.getSimpleName() + "#" + method.getName();
                if (UNSCOPED_QUERIES.containsKey(key)) {
                    excused.add(key);
                } else {
                    unscoped.add(key);
                }
            }
        }
        assertThat(unscoped).as("query methods that do not name their tenant").isEmpty();
        assertThat(excused).as("allowlisted queries still present").isEqualTo(UNSCOPED_QUERIES.keySet());
    }

    /** The two rules above, fed shapes that mention the tenant without binding it to every row. */
    @Test
    @DisplayName("the query rules refuse a tenant term that binds nothing and a join scoped on one side")
    void queryRulesRefuseLookalikes() {
        assertThat(derivedQueryNamesTenant("findByIdAndTenantId", JobEntity.class)).isTrue();
        assertThat(derivedQueryNamesTenant("findAllByTenantIdInAndStatus", JobEntity.class)).isTrue();
        for (String unscoped : List.of("findByTenantIdIsNotNull", "findAllByTenantIdNot", "findByTenantIdIsNull",
                "findByTenantIdAndStatusOrProjectId", "findAllByProjectId")) {
            assertThat(derivedQueryNamesTenant(unscoped, JobEntity.class)).as(unscoped).isFalse();
        }

        assertThat(tiesEveryAliasToTenant(
                "select j from JobEntity j where j.id = :id and j.tenantId = :tenantId", false)).isTrue();
        assertThat(tiesEveryAliasToTenant(
                "update JobEntity set status = :status where :tenantId = tenantId", false)).isTrue();
        assertThat(tiesEveryAliasToTenant("""
                select p from ProjectEntity p where p.tenantId = :tenantId
                  and exists (select 1 from ProjectMemberEntity pm where pm.projectId = p.id)""", false)).isTrue();
        assertThat(tiesEveryAliasToTenant("""
                DELETE FROM ProjectMemberEntity m WHERE m.userId = :userId
                  AND m.projectId IN (SELECT p.id FROM ProjectEntity p WHERE p.tenantId = :tenantId)""", false))
                .isTrue();
        assertThat(tiesEveryAliasToTenant(
                "SELECT 1 FROM audit_event e WHERE e.tenant_id = :tenantId AND e.action = :action", true)).isTrue();

        for (String unscoped : List.of(
                "select j from JobEntity j, ProjectEntity p where p.id = j.projectId and p.tenantId = :tenantId",
                "select j from JobEntity j where j.tenantId <> :tenantId",
                "select j from JobEntity j where j.tenantId != :tenantId",
                "select j from JobEntity j where j.tenantId = :tenantIds",
                "select m from ProjectMemberEntity m where m.projectId = :projectId and :tenantId is not null",
                "select u from UserEntity u where u.id = :tenantId")) {
            assertThat(tiesEveryAliasToTenant(unscoped, false)).as(unscoped).isFalse();
        }
        assertThat(tiesEveryAliasToTenant("SELECT * FROM job WHERE status = 'RUNNING' AND :tenantId IS NOT NULL",
                true)).isFalse();
    }

    @Test
    @DisplayName("no adapter calls an inherited by-id or whole-table method on a tenant-scoped repository")
    void noInheritedUnscopedCalls() {
        List<String> unscoped = new ArrayList<>();
        Set<String> excused = new HashSet<>();
        for (JavaClass origin : classes) {
            for (JavaAccess<?> access : accessesOf(origin)) {
                if (!(access.getTarget() instanceof AccessTarget.CodeUnitAccessTarget target)
                        || !isUnscopedInherited(target)) {
                    continue;
                }
                String key = describe(access, target);
                if (UNSCOPED_CALLS.containsKey(key)) {
                    excused.add(key);
                } else {
                    unscoped.add(key + "  (" + access.getSourceCodeLocation() + ")");
                }
            }
        }
        assertThat(unscoped).as("inherited calls that bypass the tenant predicate").isEmpty();
        assertThat(excused).as("allowlisted calls still present").isEqualTo(UNSCOPED_CALLS.keySet());
    }

    @Test
    @DisplayName("only the audited adapters query past a repository, through a JPA or Hibernate session or JDBC")
    void rawQueriesOnlyInAuditedAdapters() {
        Set<String> callers = new HashSet<>();
        for (JavaClass origin : classes) {
            for (JavaAccess<?> access : origin.getAccessesFromSelf()) {
                if (isRawQuery(access.getTarget())) {
                    callers.add(topLevel(origin).getSimpleName());
                }
            }
        }
        assertThat(callers).isEqualTo(RAW_QUERY_ADAPTERS.keySet());
    }

    // ── raw queries ───────────────────────────────────────────────────────────

    private static boolean isRawQuery(AccessTarget target) {
        JavaClass owner = target.getOwner();
        if (SESSION_TYPES.stream().anyMatch(owner::isAssignableTo)) {
            return !SESSION_CALLS_WITHOUT_A_QUERY.contains(target.getName());
        }
        return JDBC_TYPES.stream().anyMatch(owner::isAssignableTo)
                || owner.isAssignableTo(DescribedPredicate.describe("a Spring JDBC type",
                        type -> type.getPackageName().equals(SPRING_JDBC)
                                || type.getPackageName().startsWith(SPRING_JDBC + ".")));
    }

    // ── a query names its tenant ──────────────────────────────────────────────

    private record QueryText(String text, boolean nativeQuery) {}

    private static QueryText queryText(Method method) {
        NativeQuery nativeQuery = method.getAnnotation(NativeQuery.class);
        if (nativeQuery != null) {
            return new QueryText(nativeQuery.value(), true);
        }
        Query query = method.getAnnotation(Query.class);
        return query == null ? null : new QueryText(query.value(), query.nativeQuery());
    }

    private static boolean namesTenant(Method method, QueryText query, Class<?> domainType) {
        if (query != null) {
            return Arrays.stream(method.getParameters())
                    .map(p -> p.getAnnotation(Param.class))
                    .anyMatch(param -> param != null && param.value().equals("tenantId"))
                    && tiesEveryAliasToTenant(query.text(), query.nativeQuery());
        }
        return derivedQueryNamesTenant(method.getName(), domainType);
    }

    private static boolean derivedQueryNamesTenant(String methodName, Class<?> domainType) {
        PartTree tree = new PartTree(methodName, domainType);
        if (!tree.hasPredicate()) {
            return false;
        }
        // Every Or branch on its own must be scoped: `ByTenantIdAndXOrY` leaves Y open.
        for (PartTree.OrPart branch : tree) {
            boolean scoped = false;
            for (Part part : branch) {
                scoped |= part.getProperty().getLeafProperty().getSegment().equals("tenantId")
                        && TENANT_BINDING.contains(part.getType());
            }
            if (!scoped) {
                return false;
            }
        }
        return true;
    }

    /**
     * Whether every tenant-scoped entity (JPQL) or table (SQL) the text declares is tied to
     * {@code :tenantId} under its own alias — directly, or for a row scoped through a parent, by
     * its link to a parent alias. A text that declares none of them does not name the tenant.
     */
    private static boolean tiesEveryAliasToTenant(String text, boolean nativeQuery) {
        Map<Class<?>, List<String>> declared = declaredAliases(text, nativeQuery);
        if (declared.isEmpty()) {
            return false;
        }
        String tenant = nativeQuery ? "tenant_id" : "tenantId";
        for (Map.Entry<Class<?>, List<String>> entry : declared.entrySet()) {
            Parent parent = SCOPED_THROUGH_PARENT.get(entry.getKey());
            for (String alias : entry.getValue()) {
                boolean tied = parent == null
                        ? equatesToTenant(text, alias, tenant, alias.equals(name(entry.getKey(), nativeQuery)))
                        : linksToParent(text, alias, nativeQuery ? parent.linkColumn() : parent.linkProperty(),
                                declared.getOrDefault(parent.entity(), List.of()), parent.entity(), nativeQuery);
                if (!tied) {
                    return false;
                }
            }
        }
        return true;
    }

    /** Each tenant-scoped entity's declarations, by alias; an undeclared alias is the name itself. */
    private static Map<Class<?>, List<String>> declaredAliases(String text, boolean nativeQuery) {
        Map<Class<?>, List<String>> declared = new HashMap<>();
        for (Class<?> entity : tenantScoped) {
            Matcher m = Pattern.compile("(?<![\\w.])" + Pattern.quote(name(entity, nativeQuery))
                    + "(?![\\w.])(?:\\s+(?:as\\s+)?([A-Za-z_]\\w*))?", Pattern.CASE_INSENSITIVE).matcher(text);
            while (m.find()) {
                String alias = m.group(1) == null || NOT_AN_ALIAS.contains(m.group(1).toLowerCase(Locale.ROOT))
                        ? name(entity, nativeQuery) : m.group(1);
                declared.computeIfAbsent(entity, e -> new ArrayList<>()).add(alias);
            }
        }
        return declared;
    }

    private static boolean equatesToTenant(String text, String alias, String tenant, boolean undeclared) {
        String column = "(?:" + Pattern.quote(alias) + "\\s*\\." + (undeclared ? ")?" : ")") + "\\s*" + tenant;
        return Pattern.compile("(?<![\\w.])" + column + "\\s*=\\s*:tenantId(?!\\w)"
                        + "|:tenantId\\s*=\\s*(?<![\\w.])" + column + "(?![\\w.])", Pattern.CASE_INSENSITIVE)
                .matcher(text).find();
    }

    /**
     * {@code m.projectId = p.id}, {@code p.id = m.projectId} or
     * {@code m.projectId IN (SELECT p.id FROM ProjectEntity p …)}, for a declared parent alias.
     */
    private static boolean linksToParent(String text, String alias, String link, List<String> parentAliases,
                                         Class<?> parent, boolean nativeQuery) {
        String child = "(?<![\\w.])" + Pattern.quote(alias) + "\\." + link + "(?![\\w.])";
        Matcher m = Pattern.compile(child + "\\s*=\\s*(\\w+)\\.id(?![\\w.])"
                        + "|(?<![\\w.])(\\w+)\\.id\\s*=\\s*" + child
                        + "|" + child + "\\s+in\\s*\\(\\s*select\\s+(\\w+)\\.id\\s+from\\s+"
                        + Pattern.quote(name(parent, nativeQuery)) + "(?![\\w.])", Pattern.CASE_INSENSITIVE)
                .matcher(text);
        while (m.find()) {
            String parentAlias = m.group(1) != null ? m.group(1) : m.group(2) != null ? m.group(2) : m.group(3);
            if (parentAliases.contains(parentAlias)) {
                return true;
            }
        }
        return false;
    }

    private static String name(Class<?> entity, boolean nativeQuery) {
        return nativeQuery ? tableName(entity) : entity.getSimpleName();
    }

    /** Each tenant-scoped entity's JPQL name and native table name, as whole words. */
    private static List<Pattern> tenantMarkers() {
        return tenantScoped.stream()
                .flatMap(e -> Stream.of(e.getSimpleName(), tableName(e)))
                .distinct()
                .map(name -> Pattern.compile("\\b" + Pattern.quote(name) + "\\b"))
                .toList();
    }

    private static boolean namesAny(String queryText, List<Pattern> markers) {
        return markers.stream().anyMatch(marker -> marker.matcher(queryText).find());
    }

    private static String tableName(Class<?> entity) {
        Table table = entity.getAnnotation(Table.class);
        return table != null && !table.name().isEmpty() ? table.name() : entity.getSimpleName();
    }

    private static boolean hasTenantIdField(Class<?> type) {
        for (Class<?> c = type; c != null && c != Object.class; c = c.getSuperclass()) {
            if (Arrays.stream(c.getDeclaredFields()).anyMatch(f -> f.getName().equals("tenantId"))) {
                return true;
            }
        }
        return false;
    }

    // ── inherited calls ───────────────────────────────────────────────────────

    private static List<JavaAccess<?>> accessesOf(JavaClass origin) {
        List<JavaAccess<?>> accesses = new ArrayList<>(origin.getMethodCallsFromSelf());
        accesses.addAll(origin.getMethodReferencesFromSelf());
        return accesses;
    }

    private static boolean isUnscopedInherited(AccessTarget.CodeUnitAccessTarget target) {
        JavaClass owner = target.getOwner();
        String name = target.getName();
        boolean unscopedName = UNSCOPED_INHERITED.contains(name)
                || (UNSCOPED_WITHOUT_ARGUMENTS.contains(name) && target.getRawParameterTypes().isEmpty());
        if (!unscopedName || !owner.isInterface() || !owner.isAssignableTo(Repository.class)) {
            return false;
        }
        // A method reference (`jpa::deleteById`) names the interface that declares the method,
        // not the repository it was taken from, so its entity is unknown: counted as unscoped.
        if (owner.getPackageName().startsWith("org.springframework.data")) {
            return true;
        }
        return tenantScoped.contains(AbstractRepositoryMetadata.getMetadata(owner.reflect()).getDomainType());
    }

    /** {@code Caller#method -> Repository.method}, a lambda named after the method it sits in. */
    private static String describe(JavaAccess<?> access, AccessTarget target) {
        String caller = access.getOrigin().getName();
        Matcher lambda = LAMBDA.matcher(caller);
        if (lambda.matches()) {
            caller = lambda.group(1);
        }
        return access.getOriginOwner().getSimpleName() + "#" + caller
                + " -> " + target.getOwner().getSimpleName() + "." + target.getName();
    }

    private static JavaClass topLevel(JavaClass c) {
        JavaClass top = c;
        while (top.getEnclosingClass().isPresent()) {
            top = top.getEnclosingClass().get();
        }
        return top;
    }
}
