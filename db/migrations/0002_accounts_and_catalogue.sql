-- Accounts, sessions and the storefront: screenshots, ratings, reviews, likes, downloads.

ALTER TABLE users
  ADD COLUMN role text NOT NULL DEFAULT 'member' CHECK (role IN ('admin', 'publisher', 'member')),
  ADD COLUMN auth_source text NOT NULL DEFAULT 'local' CHECK (auth_source IN ('local', 'ldap')),
  ADD COLUMN external_id text,
  ADD COLUMN last_login_at timestamptz;
UPDATE users SET role = 'admin' WHERE is_admin;
ALTER TABLE users DROP COLUMN is_admin;

-- Session tokens are stored as SHA-256 hashes; the raw token only lives in the cookie.
CREATE TABLE sessions (
  id          text PRIMARY KEY,
  store_id    uuid NOT NULL REFERENCES stores(id),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  user_agent  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL
);
CREATE INDEX sessions_user ON sessions (user_id);

ALTER TABLE api_tokens ADD COLUMN token_prefix text NOT NULL DEFAULT '';

ALTER TABLE apps
  ADD COLUMN owner_id uuid REFERENCES users(id),
  ADD COLUMN icon_key text,
  ADD COLUMN homepage text,
  ADD COLUMN archived_at timestamptz;

ALTER TABLE releases
  ADD COLUMN reviewed_by uuid REFERENCES users(id),
  ADD COLUMN review_note text;

ALTER TABLE artifacts ADD COLUMN content_type text;

CREATE TABLE screenshots (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES stores(id),
  app_id       uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  storage_key  text NOT NULL,
  content_type text NOT NULL,
  caption      text,
  position     int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX screenshots_app ON screenshots (app_id, position);

CREATE TABLE reviews (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  app_id      uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  rating      smallint NOT NULL CHECK (rating BETWEEN 1 AND 5),
  body        text NOT NULL DEFAULT '' CHECK (length(body) <= 4000),
  version     text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, user_id)
);

CREATE TABLE likes (
  app_id     uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  store_id   uuid NOT NULL REFERENCES stores(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, user_id)
);

-- One row per download; aggregated on read. Old rows can be rolled up later.
CREATE TABLE downloads (
  id          bigserial PRIMARY KEY,
  store_id    uuid NOT NULL REFERENCES stores(id),
  app_id      uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  artifact_id uuid NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  os          text,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX downloads_app_time ON downloads (app_id, at);
CREATE INDEX downloads_store_time ON downloads (store_id, at);
