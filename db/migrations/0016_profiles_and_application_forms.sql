-- Profiles: people confirm who they are the first time they sign in. Username is how others can
-- find and mention them; team is the team they say they work in (it grants nothing: team
-- membership for app access stays with admins on the Teams page).
ALTER TABLE users ADD COLUMN username text;
ALTER TABLE users ADD COLUMN team text;
ALTER TABLE users ADD COLUMN profile_done_at timestamptz;
CREATE UNIQUE INDEX users_store_username ON users (store_id, lower(username)) WHERE username IS NOT NULL;

-- Developer applications: the answers to the form the admins set up, as asked at the time
-- (each with its label, so later changes to the form don't change old applications).
ALTER TABLE publisher_requests ADD COLUMN answers jsonb NOT NULL DEFAULT '[]';
