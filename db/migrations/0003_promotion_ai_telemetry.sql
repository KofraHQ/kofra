-- Promoted apps, per-app telemetry (usage events and crash reports) and grouped issues.

ALTER TABLE apps
  ADD COLUMN promoted_at timestamptz,
  ADD COLUMN promo_headline text CHECK (length(promo_headline) <= 120),
  ADD COLUMN promo_tone smallint NOT NULL DEFAULT 0 CHECK (promo_tone BETWEEN 0 AND 7),
  ADD COLUMN ingest_key text UNIQUE;

-- Raw telemetry sent by apps. Device IDs are random per install, chosen by the SDK.
CREATE TABLE telemetry_events (
  id          bigserial PRIMARY KEY,
  store_id    uuid NOT NULL REFERENCES stores(id),
  app_id      uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('session', 'event', 'error', 'crash')),
  name        text,
  message     text,
  stack       text,
  fingerprint text,
  version     text,
  os          text,
  arch        text,
  device_id   text,
  session_id  text,
  props       jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX telemetry_app_time ON telemetry_events (app_id, at);
CREATE INDEX telemetry_app_kind_time ON telemetry_events (app_id, kind, at);

-- Errors and crashes grouped by fingerprint.
CREATE TABLE issues (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  app_id      uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  fingerprint text NOT NULL,
  kind        text NOT NULL CHECK (kind IN ('error', 'crash')),
  title       text NOT NULL,
  culprit     text,
  stack       text,
  status      text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved', 'ignored')),
  count       bigint NOT NULL DEFAULT 0,
  first_seen  timestamptz NOT NULL DEFAULT now(),
  last_seen   timestamptz NOT NULL DEFAULT now(),
  first_version text,
  last_version  text,
  UNIQUE (app_id, fingerprint)
);
CREATE INDEX issues_app_status ON issues (app_id, status, last_seen DESC);
