-- Announcements: news and app updates that admins show to people as a popup.
CREATE TABLE announcements (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  kind        text NOT NULL DEFAULT 'news' CHECK (kind IN ('news', 'update', 'important')),
  title       text NOT NULL,
  body        text NOT NULL DEFAULT '',
  app_id      uuid REFERENCES apps(id) ON DELETE SET NULL,
  cta_label   text,
  cta_url     text,
  audience    text NOT NULL DEFAULT 'everyone' CHECK (audience IN ('everyone', 'publishers', 'admins')),
  starts_at   timestamptz NOT NULL DEFAULT now(),
  ends_at     timestamptz,
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX announcements_store_window ON announcements (store_id, starts_at DESC);

-- Who has seen (closed) which announcement, so it shows once per person.
CREATE TABLE announcement_reads (
  announcement_id uuid NOT NULL REFERENCES announcements(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  read_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (announcement_id, user_id)
);
