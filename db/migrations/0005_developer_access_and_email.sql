-- Developer access: people start as members and apply to become publishers; an admin decides.
CREATE TABLE publisher_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id      uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  reason        text NOT NULL,
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  decision_note text,
  decided_by    uuid REFERENCES users(id) ON DELETE SET NULL,
  decided_at    timestamptz,
  created_at    timestamptz NOT NULL DEFAULT now()
);
-- One open application per person.
CREATE UNIQUE INDEX publisher_requests_one_pending ON publisher_requests (user_id) WHERE status = 'pending';
CREATE INDEX publisher_requests_store ON publisher_requests (store_id, status, created_at DESC);

-- Email: people can opt out of store updates; announcements remember when they were emailed.
ALTER TABLE users ADD COLUMN email_updates boolean NOT NULL DEFAULT true;
ALTER TABLE announcements ADD COLUMN emailed_at timestamptz;
ALTER TABLE announcements ADD COLUMN email_recipients integer;
