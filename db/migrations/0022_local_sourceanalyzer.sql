-- A third way to scan with Fortify: sourceanalyzer installed on the Kofra server, with no SSC or ScanCentral ('sca').
ALTER TABLE source_scans DROP CONSTRAINT IF EXISTS source_scans_provider_check;
ALTER TABLE source_scans ADD CONSTRAINT source_scans_provider_check CHECK (provider IN ('ssc', 'fod', 'sca', 'test'));

-- What a scan on this server leaves besides its issues: the code files Fortify didn't read, how many it did, and
-- Fortify's results file and PDF report to download.
--   unscanned: [{ "file": "desktop/src/main.rs", "language": "Rust", "note": "…" }]. They weren't checked, so they're
--              listed and never counted as clean.
--   artifacts: { "fpr": { "key", "size" }, "pdf": { "key", "size", "template" } }
ALTER TABLE source_scans ADD COLUMN unscanned jsonb;
ALTER TABLE source_scans ADD COLUMN files_read integer;
ALTER TABLE source_scans ADD COLUMN artifacts jsonb;
