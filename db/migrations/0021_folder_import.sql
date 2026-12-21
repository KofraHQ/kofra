-- Importing installers from a folder: one on the server (inside KOFRA_IMPORT_DIRS), an S3-compatible bucket or an
-- SMB share. Kofra reads the folder and file names to work out apps, versions, platforms and categories, shows what it
-- would do, and copies the chosen files into its own storage as ordinary releases. A source can be watched, so new
-- installers dropped into it later are imported too.

ALTER TABLE releases DROP CONSTRAINT IF EXISTS releases_source_check;
ALTER TABLE releases ADD CONSTRAINT releases_source_check CHECK (source IN ('web', 'ci', 'cli', 'mcp', 'import'));

CREATE TABLE import_sources (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES stores(id),
  kind          text NOT NULL DEFAULT 'local' CHECK (kind IN ('local', 's3', 'smb')),
  -- The folder's path on the server, or the bucket or share and the folder in it, as people see it.
  path          text NOT NULL,
  -- Where to connect, without the secret: bucket, region, endpoint and access key, or server, share and user name.
  location      jsonb NOT NULL DEFAULT '{}',
  -- The S3 secret key or SMB password, encrypted with the server's key. Never sent back to the browser.
  secret_sealed text,
  -- Import new installers that appear in it, every few minutes.
  watch         boolean NOT NULL DEFAULT false,
  -- Send imported releases to the review queue even when the importing admin could publish straight away.
  review        boolean NOT NULL DEFAULT true,
  created_by    uuid REFERENCES users(id),
  created_at    timestamptz NOT NULL DEFAULT now(),
  last_run_at   timestamptz,
  last_result   jsonb,
  UNIQUE (store_id, path)
);

-- Every file brought in, so a watched source isn't read again and the same file isn't imported twice.
CREATE TABLE imported_files (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id),
  source_id   uuid REFERENCES import_sources(id) ON DELETE SET NULL,
  path        text NOT NULL,
  size        bigint NOT NULL,
  mtime_ms    bigint NOT NULL,
  sha256      text NOT NULL,
  release_id  uuid REFERENCES releases(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (store_id, path, size, mtime_ms)
);
