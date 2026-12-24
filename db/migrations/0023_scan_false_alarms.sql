-- False alarms in code scans. A reviewer or admin can mark a scanner's finding as not a real problem, with a reason.
-- The mark belongs to the app, so later scans of the same app keep it. A finding is known by its kind, its file and
-- the text of its line, so it keeps its mark when lines move. The code around it is kept as a fingerprint: when that
-- code changes, the mark no longer applies and the finding counts again until someone looks at it. Marked findings
-- stay in the report but don't count towards the store's pass rule. Marking and undoing are in the audit log.

CREATE TABLE scan_false_alarms (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id   uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  app_id     uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  -- The finding's identity: a hash of its kind, file and line text.
  key        text NOT NULL,
  -- A hash of the lines around the finding when it was marked.
  context    text NOT NULL,
  -- What the finding was when it was marked, for the report and the audit log.
  severity   text NOT NULL,
  category   text NOT NULL,
  file       text NOT NULL,
  line       integer,
  reason     text NOT NULL,
  marked_by  uuid REFERENCES users(id),
  marked_at  timestamptz NOT NULL DEFAULT now(),
  UNIQUE (app_id, key)
);

-- What counts towards the pass rule: the counts without the findings marked as false alarms.
ALTER TABLE source_scans ADD COLUMN counted jsonb;
