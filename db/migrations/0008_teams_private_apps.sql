-- Teams, and apps that only chosen teams can see.
-- visibility 'org' stays "everyone who can sign in"; the new 'teams' means only members of the chosen teams (plus the owner and admins).
ALTER TABLE apps DROP CONSTRAINT IF EXISTS apps_visibility_check;
ALTER TABLE apps ADD CONSTRAINT apps_visibility_check CHECK (visibility IN ('public', 'unlisted', 'org', 'private', 'teams'));

CREATE TABLE teams (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id   uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name       text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX teams_name ON teams (store_id, lower(name));

CREATE TABLE team_members (
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  PRIMARY KEY (team_id, user_id)
);
CREATE INDEX team_members_user ON team_members (user_id);

CREATE TABLE app_teams (
  app_id  uuid NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  team_id uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  PRIMARY KEY (app_id, team_id)
);
CREATE INDEX app_teams_team ON app_teams (team_id);
