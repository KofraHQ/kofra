-- A third way to scan with Fortify: sourceanalyzer installed on the Kofra server, with no SSC or ScanCentral ('sca').
ALTER TABLE source_scans DROP CONSTRAINT IF EXISTS source_scans_provider_check;
ALTER TABLE source_scans ADD CONSTRAINT source_scans_provider_check CHECK (provider IN ('ssc', 'fod', 'sca', 'test'));
