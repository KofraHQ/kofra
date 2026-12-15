-- What the APT and RPM repositories list about a package, read once from the file. Kept apart from artifacts,
-- which can't change after release.
CREATE TABLE package_meta (
  artifact_id uuid NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  kind        text NOT NULL CHECK (kind IN ('deb', 'rpm')),
  info        jsonb,
  error       text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (artifact_id, kind)
);
