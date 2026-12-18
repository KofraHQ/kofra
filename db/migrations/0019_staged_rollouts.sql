-- Staged rollouts and rollback.
--
-- A published release can go to some people first: the teams in rollout_teams, and rollout_percent of everyone
-- else (chosen by a stable hash, so the same people stay in as the share grows). Everyone outside it keeps getting
-- the previous version. Rolling back takes newer versions out of use ('rolled_back') so the chosen earlier version is
-- the newest again; a rolled-back version keeps its files and can be released again.

ALTER TABLE releases DROP CONSTRAINT IF EXISTS releases_state_check;
ALTER TABLE releases ADD CONSTRAINT releases_state_check CHECK (state IN
  ('draft', 'processing', 'scanning', 'scan_failed', 'in_review', 'rejected', 'scheduled', 'published', 'deprecated',
   'yanked', 'rolled_back'));

ALTER TABLE releases ADD COLUMN rollout_teams uuid[] NOT NULL DEFAULT '{}';
ALTER TABLE releases ADD COLUMN rolled_back_at timestamptz;
ALTER TABLE releases ADD COLUMN rollback_note text;

CREATE OR REPLACE FUNCTION forbid_published_artifact_change() RETURNS trigger AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM releases r WHERE r.id = OLD.release_id
             AND r.state IN ('published', 'deprecated', 'yanked', 'rolled_back')) THEN
    RAISE EXCEPTION 'artifacts of a published release are immutable';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
