-- Custom roles and approval flows.
--
-- Roles: on top of the three built-in levels (member, publisher, admin), admins define roles, each a set of
-- responsibilities (permission keys such as "releases.review" or "people.manage"), and give them to people.
CREATE TABLE roles (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name        text NOT NULL,
  description text NOT NULL DEFAULT '',
  permissions text[] NOT NULL DEFAULT '{}',
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX roles_name ON roles (store_id, lower(name));

CREATE TABLE user_roles (
  user_id    uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role_id    uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  granted_by uuid REFERENCES users(id) ON DELETE SET NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, role_id)
);
CREATE INDEX user_roles_role ON user_roles (role_id);

-- Approval flows: releases of chosen app types go through ordered stages (for example Security, then IT), each
-- approved by a team or by admins, and every decision is kept. Without any flow, the store's review setting
-- applies as before, as a single stage for the store's reviewers.
CREATE TABLE approval_flows (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id         uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  name             text NOT NULL,
  description      text NOT NULL DEFAULT '',
  -- The app types whose releases use this flow. A type belongs to one flow at most (checked by the API).
  app_types        text[] NOT NULL DEFAULT '{}',
  -- Used for app types no other flow names.
  is_default       boolean NOT NULL DEFAULT false,
  -- Which releases go through it: an app's first release, or every release.
  applies_to       text NOT NULL DEFAULT 'new-apps' CHECK (applies_to IN ('new-apps', 'every-release')),
  -- Admins' own releases go through it too (otherwise they publish straight away).
  include_admins   boolean NOT NULL DEFAULT false,
  -- Admins may decide any stage in place of its approvers (recorded as "as admin"). Off: only the stage's approvers.
  admins_override  boolean NOT NULL DEFAULT true,
  -- [{ "name": "Security", "approvers": { "kind": "reviewers" } | { "kind": "team", "id": "…" } | { "kind": "role", "id": "…" }, "required": 1 }]
  stages           jsonb NOT NULL,
  -- Questions the publisher answers when submitting: [{ "key", "label", "help", "kind", "required", "options" }]
  fields           jsonb NOT NULL DEFAULT '[]',
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX approval_flows_name ON approval_flows (store_id, lower(name));
CREATE UNIQUE INDEX approval_flows_default ON approval_flows (store_id) WHERE is_default;

-- A release waiting for approval carries a copy of its flow as it was when submitted, so editing a flow doesn't
-- change requests already under way, the stage it has reached, and the publisher's answers.
ALTER TABLE releases
  ADD COLUMN approval_flow  jsonb,
  ADD COLUMN approval_stage integer,
  ADD COLUMN details        jsonb;

-- Every decision on a release, in order: who, at which stage, approved or sent back, and why.
CREATE TABLE release_approvals (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id    uuid NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
  release_id  uuid NOT NULL REFERENCES releases(id) ON DELETE CASCADE,
  stage_index integer NOT NULL,
  stage_name  text NOT NULL,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  -- Kept as it was, so the record still reads right if the person is renamed or removed.
  user_name   text NOT NULL,
  as_admin    boolean NOT NULL DEFAULT false,
  decision    text NOT NULL CHECK (decision IN ('approved', 'rejected')),
  comment     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX release_approvals_release ON release_approvals (release_id, created_at);
CREATE UNIQUE INDEX release_approvals_once ON release_approvals (release_id, stage_index, user_id) WHERE decision = 'approved';
