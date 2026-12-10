-- ===========================================================================
--  V53__widen_repository_secret_columns.sql — room for an encrypted secret
--
--  V6 made password and secret_key VARCHAR(255), but both are written by the
--  CredentialEncryptionConverter, so what is stored is the ciphertext: a nonce,
--  the encrypted value and its tag, Base64-encoded, about a third longer than
--  the value itself plus a fixed overhead. A password or secret key of more than about
--  160 characters no longer fit, and saving the repository failed with
--  a database error. TEXT, as V39's tap_config and V40's catalog_token already
--  are for the same reason. Widening a VARCHAR to TEXT rewrites no row.
-- ===========================================================================

ALTER TABLE data_repository ALTER COLUMN password TYPE TEXT;
ALTER TABLE data_repository ALTER COLUMN secret_key TYPE TEXT;
