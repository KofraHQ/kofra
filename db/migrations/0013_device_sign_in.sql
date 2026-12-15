-- Sign-in for editors and other apps that can't show the store's sign-in page themselves (the VS Code
-- extension, for single sign-on): the app shows a short code, the person approves it in the browser,
-- and the app then receives a read-only API token.
CREATE TABLE device_codes (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  device_hash text NOT NULL UNIQUE,
  user_code   text NOT NULL UNIQUE,
  client      text NOT NULL,
  user_id     uuid REFERENCES users(id) ON DELETE CASCADE,
  status      text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'used')),
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX device_codes_expires ON device_codes (expires_at);
