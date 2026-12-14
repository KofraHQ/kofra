-- Kofra initial schema.
-- Every row carries store_id so one deployment can later host many stores, isolated with
-- row-level security. Published releases and artifacts are immutable.

-- gen_random_uuid() is built into PostgreSQL 13 and later; no extension needed.

CREATE TABLE stores (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slug          text NOT NULL UNIQUE,
  name          text NOT NULL,
  domain        text UNIQUE,
  settings      jsonb NOT NULL DEFAULT '{}',
  theme         jsonb NOT NULL DEFAULT '{}',
  policy        jsonb NOT NULL DEFAULT '{}',
  setup_done_at timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES stores(id),
  email         text NOT NULL,
  name          text,
  password_hash text,
  totp_secret   text,
  is_admin      boolean NOT NULL DEFAULT false,
  status        text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'invited', 'disabled')),
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, email)
);

CREATE TABLE identities (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store_id   uuid NOT NULL REFERENCES stores(id),
  provider   text NOT NULL,
  subject    text NOT NULL,
  PRIMARY KEY (store_id, provider, subject)
);

CREATE TABLE passkeys (
  id            bytea PRIMARY KEY,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store_id      uuid NOT NULL REFERENCES stores(id),
  public_key    bytea NOT NULL,
  sign_count    bigint NOT NULL DEFAULT 0,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE organizations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES stores(id),
  slug            text NOT NULL,
  name            text NOT NULL,
  verified_domain text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, slug)
);

CREATE TABLE memberships (
  org_id   uuid NOT NULL REFERENCES organizations(id) ON DELETE CASCADE,
  user_id  uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store_id uuid NOT NULL REFERENCES stores(id),
  role     text NOT NULL CHECK (role IN ('owner', 'maintainer', 'releaser', 'viewer')),
  PRIMARY KEY (org_id, user_id)
);

CREATE TABLE apps (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  org_id      uuid NOT NULL REFERENCES organizations(id),
  slug        text NOT NULL,
  type        text NOT NULL,
  external_id text,
  visibility  text NOT NULL CHECK (visibility IN ('public', 'unlisted', 'org', 'private')),
  category    text,
  licence     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, slug),
  -- Nobody else can publish under an app's package name, bundle ID or extension ID.
  UNIQUE (store_id, type, external_id)
);

CREATE TABLE listings (
  app_id            uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  store_id          uuid NOT NULL REFERENCES stores(id),
  locale            text NOT NULL,
  title             text NOT NULL,
  short_description text NOT NULL DEFAULT '',
  description       text NOT NULL DEFAULT '',
  ai_suggested      text[] NOT NULL DEFAULT '{}',
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, locale)
);

CREATE TABLE releases (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES stores(id),
  app_id          uuid NOT NULL REFERENCES apps(id),
  version         text NOT NULL,
  channel         text NOT NULL DEFAULT 'stable',
  state           text NOT NULL DEFAULT 'draft' CHECK (state IN
                    ('draft', 'processing', 'in_review', 'rejected', 'scheduled', 'published', 'deprecated', 'yanked')),
  rollout_percent smallint NOT NULL DEFAULT 100 CHECK (rollout_percent BETWEEN 0 AND 100),
  notes           text,
  source          text NOT NULL CHECK (source IN ('web', 'ci', 'cli', 'mcp')),
  provenance      jsonb,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  published_at    timestamptz,
  UNIQUE (app_id, version)
);

CREATE TABLE artifacts (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id           uuid NOT NULL REFERENCES stores(id),
  release_id         uuid NOT NULL REFERENCES releases(id),
  file_name          text NOT NULL,
  size               bigint NOT NULL,
  sha256             text NOT NULL CHECK (sha256 ~ '^[a-f0-9]{64}$'),
  os                 text NOT NULL,
  arch               text NOT NULL,
  storage_key        text NOT NULL,
  adapter            text,
  inspect_result     jsonb,
  signer_fingerprint text,
  scan_state         text NOT NULL DEFAULT 'pending',
  created_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (release_id, file_name)
);

CREATE TABLE check_results (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES stores(id),
  release_id   uuid NOT NULL REFERENCES releases(id),
  artifact_id  uuid REFERENCES artifacts(id),
  check_name   text NOT NULL,
  status       text NOT NULL CHECK (status IN ('pass', 'warn', 'fail', 'error')),
  details      jsonb,
  tool_version text,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE trusted_publishers (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  app_id      uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  provider    text NOT NULL,
  issuer      text NOT NULL,
  -- Matched on immutable IDs (repository_id, owner_id), plus workflow, environment and ref.
  constraints jsonb NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE api_tokens (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES stores(id),
  user_id      uuid REFERENCES users(id) ON DELETE CASCADE,
  org_id       uuid REFERENCES organizations(id) ON DELETE CASCADE,
  name         text NOT NULL,
  token_hash   text NOT NULL UNIQUE,
  scopes       text[] NOT NULL,
  app_ids      uuid[],
  expires_at   timestamptz NOT NULL,
  last_used_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now()
);

-- Append-only and hash-chained: each entry stores the hash of the one before it.
CREATE TABLE audit_events (
  id         bigserial PRIMARY KEY,
  store_id   uuid NOT NULL REFERENCES stores(id),
  actor_id   uuid,
  source     text NOT NULL,
  action     text NOT NULL,
  target     text,
  details    jsonb,
  prev_hash  text,
  hash       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE download_daily (
  store_id     uuid NOT NULL REFERENCES stores(id),
  artifact_id  uuid NOT NULL REFERENCES artifacts(id),
  day          date NOT NULL,
  count        bigint NOT NULL DEFAULT 0,
  unique_count bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (artifact_id, day)
);

-- Refuse changes to published artifacts at the database level too.
CREATE FUNCTION forbid_published_artifact_change() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM releases r WHERE r.id = OLD.release_id
             AND r.state IN ('published', 'deprecated', 'yanked')) THEN
    RAISE EXCEPTION 'artifacts of a published release are immutable';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER artifacts_immutable
  BEFORE UPDATE OR DELETE ON artifacts
  FOR EACH ROW EXECUTE FUNCTION forbid_published_artifact_change();

CREATE INDEX releases_app_state ON releases (app_id, state);
CREATE INDEX audit_events_store_time ON audit_events (store_id, created_at);
