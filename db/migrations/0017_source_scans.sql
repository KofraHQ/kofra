-- Source code with each release, and a security scan of it before review.
--
-- A publisher attaches the release's source three ways: a GitLab project at a branch, tag or commit; an SVN path at
-- a revision; or a zip when no source control is used. Kofra keeps a snapshot of the code exactly as it was at that
-- commit or revision, so what was scanned and reviewed can always be looked at again.
--
-- When code scanning is on, the snapshot is sent to the store's scanner (Fortify SSC with ScanCentral SAST, or
-- Fortify on Demand). A release waits in 'scanning' until the result is back. If it meets the store's pass rule it
-- moves on (to review, or straight to published when it needs no review); if not it waits in 'scan_failed' with the
-- report, and the publisher sends fixed source for the same release without filling in its form again.

ALTER TABLE releases DROP CONSTRAINT IF EXISTS releases_state_check;
ALTER TABLE releases ADD CONSTRAINT releases_state_check CHECK (state IN
  ('draft', 'processing', 'scanning', 'scan_failed', 'in_review', 'rejected', 'scheduled', 'published', 'deprecated', 'yanked'));

CREATE TABLE source_snapshots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  release_id  uuid NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('gitlab', 'svn', 'zip')),
  -- gitlab: the project's path (group/app) and id; svn: the repository address; zip: the uploaded file's name.
  repo        text NOT NULL,
  repo_id     text,
  -- What the publisher picked: a branch, tag or commit for GitLab, a revision (or HEAD) for SVN.
  ref         text,
  -- What it resolved to when the snapshot was taken: the full commit SHA, or the SVN revision number.
  revision    text,
  storage_key text NOT NULL,
  size        bigint NOT NULL,
  sha256      text NOT NULL,
  created_by  uuid REFERENCES users(id),
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX source_snapshots_release ON source_snapshots (release_id, created_at DESC);

CREATE TABLE source_scans (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id     uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  release_id   uuid NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  snapshot_id  uuid NOT NULL REFERENCES source_snapshots(id) ON DELETE CASCADE,
  -- ssc: Fortify Software Security Center with ScanCentral SAST; fod: Fortify on Demand; test: Kofra's built-in
  -- stand-in for trying the flow without a scanner.
  provider     text NOT NULL CHECK (provider IN ('ssc', 'fod', 'test')),
  -- queued: waiting to be sent; running: sent, waiting for the result; passed / failed: judged against the rule;
  -- error: the scanner couldn't be reached or refused the job (the release stays in 'scanning' and can be retried).
  status       text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'passed', 'failed', 'error')),
  -- The scanner's own id for the job (ScanCentral job token, FoD scan id), and where to find it in its UI.
  external_id  text,
  report_url   text,
  -- { "critical": 0, "high": 2, "medium": 5, "low": 9 }
  counts       jsonb,
  -- [{ "severity": "High", "category": "SQL Injection", "file": "src/db.js", "line": 42, "message": "…" }]
  issues       jsonb NOT NULL DEFAULT '[]',
  -- The pass rule as it was when the result was judged.
  rule         jsonb,
  error        text,
  -- For the scanner's internal state between polls (SSC version id, FoD release id…).
  state        jsonb NOT NULL DEFAULT '{}',
  next_poll_at timestamptz NOT NULL DEFAULT now(),
  created_at   timestamptz NOT NULL DEFAULT now(),
  started_at   timestamptz,
  finished_at  timestamptz
);
CREATE INDEX source_scans_release ON source_scans (release_id, created_at DESC);
CREATE INDEX source_scans_open ON source_scans (next_poll_at) WHERE status IN ('queued', 'running');

-- People's own source control sign-ins: a GitLab sign-in (OAuth), or their SVN user name and password.
-- Tokens and passwords are sealed with the server's key before they're stored.
CREATE TABLE scm_connections (
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id       uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider       text NOT NULL CHECK (provider IN ('gitlab', 'svn')),
  username       text,
  secret_sealed  text NOT NULL,
  refresh_sealed text,
  expires_at     timestamptz,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (user_id, provider)
);
