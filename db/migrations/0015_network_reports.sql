-- Network checks: which internet addresses each uploaded file may contact, shown to the people approving it.
--
-- Two sources per file. "static" is Kofra reading the file itself (addresses, URLs and analytics SDKs written in
-- it), run in the background after every upload. "sandbox" is what an outside sandbox saw the file contact when it
-- was installed and run, posted back through the API. Whether an address is allowed is worked out when the report is
-- read, against the store's list of allowed addresses, so changing that list updates every report.
CREATE TABLE network_reports (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  artifact_id uuid NOT NULL REFERENCES artifacts(id) ON DELETE CASCADE,
  source      text NOT NULL CHECK (source IN ('static', 'sandbox')),
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'done', 'failed')),
  -- static: 'full' when every part of the file could be read, 'partial' when some was compressed in a way Kofra
  -- can't open (cabinets inside an MSI, NSIS or Inno Setup installers). Sandbox reports are 'full'.
  coverage    text CHECK (coverage IN ('full', 'partial')),
  -- [{ "host", "ports": [443], "examples": ["https://…"], "where": ["lib/x.dll"], "sdk": "Sentry" }]
  hosts       jsonb NOT NULL DEFAULT '[]',
  -- Analytics and crash-reporting SDKs found, by name.
  sdks        jsonb NOT NULL DEFAULT '[]',
  -- Why coverage is partial, or what the sandbox said.
  notes       text,
  error       text,
  -- The sandbox that ran it, as it named itself ("CAPE 2.4").
  tool        text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  UNIQUE (artifact_id, source)
);
CREATE INDEX network_reports_pending ON network_reports (created_at) WHERE status = 'pending';
