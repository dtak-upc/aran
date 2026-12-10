-- The development realm's `demo` account (password `demo`) as an owner of the development seed's
-- Demo Org, beside alice. scripts/startup.sh runs this against the development database once the
-- backend has migrated it.
--
-- Aran refuses to add `demo` to an organization on every route (DEMONSTRATION_ACCOUNT): the realm
-- that standalone installs import seeds it with a published password, so as a member it would be a
-- credential anyone can read. A development stack publishes alice's password too, so the refusal
-- protects nothing here. This file is applied by the development launcher only; no migration,
-- seed or test fixture carries it, so the integration tests keep alice as the only owner.
--
-- Idempotent. The user row is created when `demo` has never signed in and is found by its Keycloak
-- subject when it has. The membership is left alone when the Demo Org is missing or `demo` already
-- belongs to an organization, including one it was moved to by hand.

INSERT INTO app_user (subject, email, display_name)
VALUES ('00000000-0000-0000-0000-000000000003', 'demo@example.com', 'Demo User')
ON CONFLICT (subject) DO NOTHING;

INSERT INTO membership (user_id, tenant_id, role)
SELECT u.id, t.id, 'OWNER'
FROM app_user u
JOIN tenant t ON t.id = '00000000-0000-0000-0000-000000000001'
WHERE u.subject = '00000000-0000-0000-0000-000000000003'
ON CONFLICT DO NOTHING;
