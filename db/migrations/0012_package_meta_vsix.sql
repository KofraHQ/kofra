-- The VS Code extension gallery also keeps what it read from each .vsix.
ALTER TABLE package_meta DROP CONSTRAINT package_meta_kind_check;
ALTER TABLE package_meta ADD CONSTRAINT package_meta_kind_check CHECK (kind IN ('deb', 'rpm', 'vsix'));
