-- Sign-in with SAML 2.0, and reading the audit log in the console.

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_auth_source_check;
ALTER TABLE users ADD CONSTRAINT users_auth_source_check CHECK (auth_source IN ('local', 'ldap', 'oidc', 'saml'));

-- Sign-in requests waiting for the identity provider's answer, and assertions already used, so a
-- response is accepted once and only for a request this server made. Rows expire within hours.
CREATE TABLE saml_cache (
  key        text PRIMARY KEY,
  value      text NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE INDEX saml_cache_expiry ON saml_cache (expires_at);

-- The audit log is read newest first, often for one kind of event.
CREATE INDEX audit_events_store_id ON audit_events (store_id, id DESC);
CREATE INDEX audit_events_store_action ON audit_events (store_id, action, id DESC);
