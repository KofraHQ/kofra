# REST API

Everything the web store does goes through this API, so anything you can do in the browser you
can script. The base path is `/api/v1`.

## Conventions

- Requests and responses are JSON unless noted (uploads are `multipart/form-data`).
- Errors use [RFC 9457 problem details](https://www.rfc-editor.org/rfc/rfc9457):

  ```json
  { "type": "about:blank", "title": "Version 1.4.0 already exists. Published versions can't be replaced; use a new version number.", "status": 409 }
  ```

  Validation errors are `422` with the problems in `detail`.
- IDs are UUIDs. Times are ISO 8601 in UTC.

## Authentication

| Client | How |
| --- | --- |
| Browser | `POST /api/v1/auth/login` sets an HTTP-only `kofra_session` cookie. Requests that change something must come from the store's own origin (checked with `Origin`, or `Referer`) |
| Scripts and CI | `Authorization: Bearer kfr_…` with an [API token](/publish/tokens) |
| Apps sending telemetry | `X-Kofra-Key: kti_…` on `/ingest/v1/events` only |

Roles: `member` < `publisher` < `admin`. API tokens act with their creator's role but **never
as an admin**: admin endpoints need a signed-in session. When the store requires sign-in, every
catalogue endpoint needs authentication.

The **Who** column below gives the lowest role that can call an endpoint. *Owner* means the
app's owner or an admin.

## Setup and store

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/healthz` | anyone | `{ ok, database }`. For load balancers and probes |
| GET | `/api/v1/setup/status` | anyone | `{ setupRequired }` |
| POST | `/api/v1/setup` | setup token | Header `x-setup-token`. Body `{ admin: { email, password, name? }, store: { name, slug?, tagline? }, theme?, policy? }`. Signs the admin in |
| GET | `/api/v1/store` | anyone | Name, theme, accepted app types, `requireSignIn`, `aiEnabled`, `desktopUrl` |
| GET | `/api/v1/desktop/update` | anyone | Kofra Desktop's update check. Query `target`, `arch`, `current`, `bundle`. The newer version's `{ version, notes, pub_date, url, signature }`, or 204 when there is none |
| GET | `/api/v1/desktop/update/file/:version/:name` | anyone | A file from the current update list, downloaded once and kept by the store |
| GET | `/api/v1/store/settings` | admin | Adds policy, LDAP status and database kind |
| PATCH | `/api/v1/store` | admin | `{ name?, tagline?, supportEmail?, theme?, policy? }` |
| POST | `/api/v1/theme/preview` | anyone | Theme tokens → scoped CSS and contrast problems |
| GET | `/theme.css` | anyone | The store's theme as CSS variables |

## Accounts and tokens

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/auth/methods` | anyone | `{ password: true, ldap: { label } \| null, oidc: { label } \| null, saml: { label } \| null }` |
| POST | `/api/v1/auth/login` | anyone | `{ username, password }`. Local accounts first, then LDAP. 10 failures in 15 minutes → `429` |
| POST | `/api/v1/auth/logout` | signed in | |
| GET | `/api/v1/me` | signed in | `401` when signed out |
| GET | `/api/v1/auth/session` | anyone | `{ user }`, or `{ user: null }` when signed out |
| GET | `/api/v1/auth/saml/metadata` | anyone | This store's SAML service provider metadata (XML), when SAML is set up |
| GET | `/api/v1/auth/saml/start` | anyone | `?next=/path`. Sends the browser to the SAML provider |
| POST | `/api/v1/auth/saml/acs` | the provider | Where the provider posts its answer (form-encoded). Signs the person in and returns to `next` |
| GET | `/api/v1/tokens` | publisher | Your tokens (never the token values) |
| POST | `/api/v1/tokens` | publisher, session | `{ name, scopes?: ["publish"], expiresInDays?: 30 \| 90 \| 365 }` → `201 { id, token }`. The token is shown once. Scopes: `publish`, `read`, or (admins only) `sandbox`, which reaches only the sandbox endpoints and downloads |
| DELETE | `/api/v1/tokens/:id` | publisher | Revoke |
| GET | `/api/v1/users` | admin | Everyone who can sign in |
| POST | `/api/v1/users` | admin | Create a local account: `{ email, password, role, name? }` |
| PATCH | `/api/v1/users/:id` | admin | `{ role?, status?: "active" \| "disabled", password? }` |

## Apps

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/apps` | viewer | Query: `type`, `q`, `os`, `arch`, `mine=1`. Each item includes `match` (the file for the device), `platforms`, rating, installs, likes, `promotedAt`. Apps with a match come first |
| POST | `/api/v1/apps` | publisher | `{ slug, name, type, summary, description?, category?, homepage? }` → `201` |
| GET | `/api/v1/apps/:slug` | viewer | Listing, screenshots, releases with files, `latest`, `match`, rating histogram, installs (30 days), likes, your review, `canManage` |
| PATCH | `/api/v1/apps/:slug` | owner | `{ name?, summary?, description?, category?, homepage? }` |
| DELETE | `/api/v1/apps/:slug` | owner | Archives the app |
| POST | `/api/v1/apps/:slug/icon` | owner | Multipart image |
| POST | `/api/v1/apps/:slug/screenshots` | owner | Multipart, one or more images (PNG, JPEG, WebP, up to 10 MB) |
| DELETE | `/api/v1/apps/:slug/screenshots/:id` | owner | |
| PUT | `/api/v1/apps/:slug/promote` | admin | Feature on Discover: `{ headline?, tone?: 0–7 }` |
| DELETE | `/api/v1/apps/:slug/promote` | admin | Stop featuring |
| GET | `/media/screenshot/:id`, `/media/icon/:slug` | viewer | Images |

App `type` is one of `generic` (shown as *File*), `windows`, `macos`, `linux`, `android`, `ios`,
`vscode-extension`, `python`, `firmware`, `web`, `mcp-server`, `browser-extension`.

## Releases

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| POST | `/api/v1/apps/:slug/releases` | owner | Multipart. Fields first: `version`, `channel?`, `notes?`, `os?`, `arch?`, `os:<file name>?`, `arch:<file name>?`, `detail:<key>` for each [approval question](/admin/review#questions-for-the-publisher), `rolloutPercent?` (0–100) and `rolloutTeams?` (team names or IDs, comma separated) for a [staged rollout](/publish/rollouts); `sbom?` (one CycloneDX or SPDX JSON file); then one or more `files`. → `{ id, version, state, approval?, rollout: { percent, teams }, sbom }` |
| GET | `/api/v1/releases?state=in_review` | Review releases | Releases in a state |
| GET | `/api/v1/approvals` | signed in | Releases waiting, with `flow`, `stage`, `details`, `decisions`, `canDecide`, and each file's `network` report. Approvers see the ones at their step; reviewers see all. Admins also get `allowedHosts` |
| GET | `/api/v1/approvals/summary` | signed in | `{ waiting, approver }` |
| POST | `/api/v1/releases/:id/approve` | step's approvers | `{ comment? }`. Approves the current step; the last one publishes. → `{ state, stage, stages }`. `409` while the [network check](/admin/review#network-check) is still running |
| POST | `/api/v1/releases/:id/reject` | step's approvers | `{ note }`, shown to the publisher |
| GET | `/api/v1/releases/:id/approvals` | owner, approvers | The flow, current step, the publisher's answers and every decision |
| POST | `/api/v1/releases/:id/yank` | Withdraw releases | Withdraw a published release |
| PUT | `/api/v1/releases/:id/rollout` | owner, Manage apps | `{ percent, teams? }` (team names or IDs). Widen, narrow or finish a [staged rollout](/publish/rollouts); `percent: 0` needs a team → `{ percent, teams }` |
| GET | `/api/v1/apps/:slug/rollout-teams` | owner, Manage apps | The teams a rollout can name: `{ items: [{ id, name }] }` |
| POST | `/api/v1/apps/:slug/rollback` | owner, Manage apps | `{ version, reason? }`. Every newer live version becomes `rolled_back` and `version` is out to everyone → `{ version, rolledBack: [versions] }`. `409` if it's already the newest, or was never released |
| POST | `/api/v1/releases/:id/restore` | owner, Manage apps | Release a rolled-back version again, to the people it was out to before → `{ state, percent }` |
| GET | `/api/v1/releases/:id/network` | owner, Review releases | Each file's network report: `{ items: [{ id, fileName, static, sandbox, unlisted }] }` |
| GET | `/api/v1/network-checks/queue` | admin, sandbox token | Files of releases waiting for approval with no sandbox report yet: `{ items: [{ id, fileName, sha256, size, os, arch, app, version, download, report }] }` |
| PUT | `/api/v1/artifacts/:id/network-report` | admin, sandbox token | `{ tool, connections: [{ host?, ip?, port?, protocol? }], notes? }`. Records what a sandbox saw the file contact, replacing an earlier sandbox report → the report |

A network report is `{ source: "static" \| "sandbox", status: "pending" \| "done" \| "failed", coverage: "full" \| "partial", hosts: [{ host, ports, examples, where, sdk?, status: "allowed" \| "unlisted" \| "usual", reason? }], sdks, notes, unlisted }`. `status` is worked out against the store's allowed addresses each time it's read.

## SBOMs

See [SBOM](/publish/sbom). Anyone who can see the version can read its SBOM; others get `404`.

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/apps/:slug/releases/:version/sbom` | viewer | The latest SBOM file of the version, `application/vnd.cyclonedx+json` or `application/spdx+json`. `404` when there's none |
| GET | `/api/v1/apps/:slug/releases/:version/sbom/components?q=&page=` | viewer | `{ sbom: { format, specVersion, origin, components, note, createdAt }, total, page, pageSize, items: [{ name, version, purl, licenses }] }`, 50 a page, `q` matches name, purl or licence |
| POST | `/api/v1/apps/:slug/releases/:version/sbom` | owner | Multipart, one file in the field `sbom`. Adds an SBOM to a version that's already uploaded; the newest one is shown. → `201 { format, specVersion, components }` |

## Approval flows and roles

Admins only, signed in (not with API tokens), except the preview.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/v1/approval-flows` | Flows, with `waiting` counts, and the store's `reviewMode` |
| POST / PUT / DELETE | `/api/v1/approval-flows`, `/api/v1/approval-flows/:id` | `{ name, description?, appTypes, isDefault?, appliesTo: "new-apps" \| "every-release", includeAdmins?, adminsOverride?, stages: [{ name, approvers: { kind: "reviewers" } \| { kind: "team" \| "role", id }, required }], fields: [{ key, label, help?, kind: "text" \| "textarea" \| "url" \| "select", required?, options? }] }` |
| GET | `/api/v1/approval-flows/preview?slug=` or `?type=` | Publishers: whether the next release needs approval, the flow's steps and its questions |
| GET | `/api/v1/roles`, `/api/v1/roles/permissions` | Roles with members; the responsibilities a role can have |
| POST / PATCH / DELETE | `/api/v1/roles`, `/api/v1/roles/:id` | `{ name, description?, permissions: [] }` |
| PUT | `/api/v1/roles/:id/members` | `{ ids }`: everyone who holds the role |
| PUT | `/api/v1/users/:id/roles` | `{ ids }`: every role a person holds |
| GET | `/api/v1/theme/presets` | Theme presets (anyone) |

`GET /api/v1/auth/session` includes the person's `permissions` (every one for admins), `roles` and `approver`.
| GET | `/download/:fileId` | viewer | Streams the file and counts the install |

## Ratings, reviews, likes and statistics

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/apps/:slug/reviews` | viewer | `?page=` (20 per page) |
| PUT | `/api/v1/apps/:slug/review` | signed in | `{ rating: 1–5, body? }`. One per person; owners can't review their own app |
| DELETE | `/api/v1/apps/:slug/review` | signed in | Delete your review |
| DELETE | `/api/v1/reviews/:id` | admin | Moderation |
| PUT / DELETE | `/api/v1/apps/:slug/like` | signed in | Like / unlike |
| GET | `/api/v1/stats` | admin | `?range=30d \| 90d \| 1y` (default `30d`) → `totals` (with `downloadsInRange`), `daily` (per day, or per week for `1y`), `byOs`, `topApps` |
| GET | `/api/v1/stats.csv` | admin | Same `range`. One row per day, app, version and platform: `date,app,name,version,platform,installs,people` |
| GET | `/api/v1/apps/:slug/installs` | owner | `?range=24h \| 7d \| 30d \| 90d \| 1y` (default `30d`; per hour for `24h`, per week for `1y`) → `totals` (`installs`, `people`, `allTime`), `series`, `versions` (installs and people per version), `platforms` |
| GET | `/api/v1/apps/:slug/installs.csv` | owner | Same `range`. One row per day, version and platform: `date,version,platform,installs,people` |

## Audit log

People with the **See the audit log** responsibility, and admins.

| Method | Path | Notes |
| --- | --- | --- |
| GET | `/api/v1/audit` | Newest first: `{ items: [{ id, at, source: "web" \| "api", action, target, details, actor: { id, email, name } \| null }], next }`. Filters: `action` (end it with `.` for a whole area, such as `auth.`), `actor` (part of a name or email), `q` (part of the target, action or details), `from` and `to` (dates, `YYYY-MM-DD`), `limit` (up to 200, default 50). Pass `next` back as `before` for older events |
| GET | `/api/v1/audit/actions` | `{ items: [{ action, count }] }`: every action recorded, with how many times |
| GET | `/api/v1/audit.csv` | The same filters, as CSV, up to 100,000 rows. Recorded as `audit.export` |

## Announcements

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/announcements/current` | viewer | Live announcements for your role that you haven't seen, important first, at most 5 |
| POST | `/api/v1/announcements/:id/read` | signed in | Mark as seen → `204` |
| GET | `/api/v1/announcements` | admin | All, with `status` (`live`, `scheduled`, `ended`), `reads`, `createdBy`, and `people` per audience |
| POST | `/api/v1/announcements` | admin | `{ title, kind?: "news" \| "update" \| "important", body?, app?: slug, ctaLabel?, ctaUrl?, audience?: "everyone" \| "publishers" \| "admins", startsAt?, endsAt? }` → `201 { id }`. Button text and link go together; links start with `https://` or `/` |
| PATCH | `/api/v1/announcements/:id` | admin | Any of the fields above. `endsAt: <now>` ends it |
| DELETE | `/api/v1/announcements/:id` | admin | |

## AI assistant

All return `409` when the assistant isn't connected. See [AI assistant](/configure/ai).

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/ai/status` | signed in | `{ enabled, model, vision }` |
| GET | `/api/v1/ai/settings` | admin | `{ baseUrl, model, visionModel, hasApiKey }` or `null`. The key is never returned |
| PUT | `/api/v1/ai/settings` | admin | `{ baseUrl, model, visionModel?, apiKey? }`. Leave out `apiKey` to keep the saved one; send `""` to remove it |
| DELETE | `/api/v1/ai/settings` | admin | Turn the assistant off |
| POST | `/api/v1/ai/test` | admin | Optional `{ baseUrl, model, apiKey }` to test before saving → `{ ok, reply, ms }` |
| POST | `/api/v1/ai/listing` | publisher | `{ name, type, summary?, description?, notes?, fileNames? }` → `{ summary, description, category? }` |
| POST | `/api/v1/ai/release-notes` | publisher | `{ name, version, changes, previous? }` → `{ notes }` |
| POST | `/api/v1/apps/:slug/screenshots/:id/describe` | owner | Writes and saves alt text → `{ caption }` |
| GET | `/api/v1/ai/insights` | admin | `{ headline, insights: [{ kind: "opportunity" \| "risk" \| "info", title, detail, action? }], generatedAt }` |

## Telemetry

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| POST | `/ingest/v1/events` | ingest key | See [event format](./events) |
| GET | `/api/v1/apps/:slug/telemetry/key` | owner | `{ key }` (or `null`) |
| POST | `/api/v1/apps/:slug/telemetry/key` | owner | Create or replace the key → `{ key }` |
| GET | `/api/v1/apps/:slug/telemetry/summary` | owner | `?range=24h \| 7d \| 30d \| 90d \| 1y` → `totals`, `crashFreeSessions`, `series`, `byVersion`, `byOs`, `topEvents` |
| GET | `/api/v1/apps/:slug/issues` | owner | `?status=open \| resolved \| ignored` (100 most recent) |
| GET | `/api/v1/apps/:slug/issues/:id` | owner | Stack, counts by version, 20 recent reports |
| PATCH | `/api/v1/apps/:slug/issues/:id` | owner | `{ status: "open" \| "resolved" \| "ignored" }` |
| GET | `/api/v1/apps/:slug/telemetry/live` | owner | Server-sent events: one `data:` JSON line per event as it arrives |

## Examples

Sign in and list apps for a Linux ARM64 device:

```bash
curl -c jar -H "content-type: application/json" -H "origin: https://apps.example.com" \
  -d '{"username":"me@example.com","password":"…"}' https://apps.example.com/api/v1/auth/login
curl -b jar "https://apps.example.com/api/v1/apps?os=linux&arch=arm64"
```

Download the right file for a device in a script:

```bash
url=$(curl -s -H "Authorization: Bearer $KOFRA_TOKEN" \
  "https://apps.example.com/api/v1/apps/fleet-flasher?os=windows&arch=x64" | jq -r .match.url)
curl -fLo installer.msi -H "Authorization: Bearer $KOFRA_TOKEN" "https://apps.example.com$url"
```
