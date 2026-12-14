-- Apps that are visible to everyone but only usable by people who ask and are approved.
ALTER TABLE apps DROP CONSTRAINT IF EXISTS apps_visibility_check;
ALTER TABLE apps ADD CONSTRAINT apps_visibility_check CHECK (visibility IN ('public', 'unlisted', 'org', 'private', 'teams', 'request'));

-- People an owner or admin has let in one by one.
CREATE TABLE app_access (
  app_id     uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (app_id, user_id)
);

CREATE TABLE access_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  app_id        uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  note          text NOT NULL DEFAULT '',
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  decision_note text,
  decided_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX access_requests_one_pending ON access_requests (app_id, user_id) WHERE status = 'pending';
CREATE INDEX access_requests_store ON access_requests (store_id, status, created_at DESC);
