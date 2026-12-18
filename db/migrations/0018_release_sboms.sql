-- A software bill of materials (SBOM) for each release: what's inside it, for IT's vulnerability and licence checks.
--
-- The publisher sends one (CycloneDX or SPDX JSON, usually made in their pipeline by Syft or cdxgen), or Kofra makes a
-- CycloneDX one from the lock files in the release's source code and the packages bundled in its files. The file is
-- kept as it came; `components` is Kofra's own list of what it names, for the store's pages and search. Sending a
-- new SBOM for a release adds a row, and the newest is the one people see.

CREATE TABLE release_sboms (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id        uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  release_id      uuid NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  format          text NOT NULL CHECK (format IN ('cyclonedx', 'spdx')),
  spec_version    text NOT NULL,
  -- publisher: sent with the release or later; kofra: made by the store.
  origin          text NOT NULL CHECK (origin IN ('publisher', 'kofra')),
  file_name       text NOT NULL,
  storage_key     text NOT NULL,
  size            bigint NOT NULL,
  sha256          text NOT NULL,
  component_count integer NOT NULL,
  -- [{ "name": "lodash", "version": "4.17.21", "purl": "pkg:npm/lodash@4.17.21", "licenses": ["MIT"] }]
  components      jsonb NOT NULL DEFAULT '[]',
  -- How Kofra made it (which files it read), shown with Kofra-made SBOMs.
  note            text,
  created_by      uuid REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX release_sboms_release ON release_sboms (release_id, created_at DESC);
