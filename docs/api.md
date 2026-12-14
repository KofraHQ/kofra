# API

Everything the web UI does goes through this API. Requests and responses are JSON unless
noted. Errors use [RFC 9457](https://www.rfc-editor.org/rfc/rfc9457) problem details:

```json
{ "type": "about:blank", "title": "Version 1.4.0 already exists…", "status": 409 }
```

## Authentication

- **Browser:** `POST /api/v1/auth/login` sets an HTTP-only `kofra_session` cookie. Changes made
  with the cookie must come from the store's own origin (checked with `Origin` / `Referer`).
- **Scripts and CI:** `Authorization: Bearer kfr_…` with an API token from **Account**.

Roles: `member` < `publisher` < `admin`. When the store requires sign-in, every catalogue
endpoint needs authentication.

## Endpoints

### Setup and store

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/healthz` | anyone | `{ ok, database }` |
| GET | `/api/v1/setup/status` | anyone | `{ setupRequired }` |
| POST | `/api/v1/setup` | setup token | Header `x-setup-token`. Body: `{ admin: { email, password, name? }, store: { name, slug?, tagline? }, theme?, policy? }`. Signs the admin in |
| GET | `/api/v1/store` | anyone | Name, theme, accepted app types, `requireSignIn` |
| GET | `/api/v1/store/settings` | admin | Adds policy, LDAP status, database kind |
| PATCH | `/api/v1/store` | admin | `{ name?, tagline?, supportEmail?, theme?, policy? }` |
| POST | `/api/v1/theme/preview` | anyone | Theme tokens → scoped CSS and contrast issues |
| GET | `/theme.css` | anyone | The store's theme as CSS variables |

### Accounts

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/auth/methods` | anyone | `{ password: true, ldap: { label } \| null }` |
| POST | `/api/v1/auth/login` | anyone | `{ username, password }`; local first, then LDAP. 10 failures per 15 min → 429 |
| POST | `/api/v1/auth/logout` | signed in | |
| GET | `/api/v1/me` | signed in | 401 when signed out |
| GET | `/api/v1/auth/session` | anyone | `{ user }` or `{ user: null }` |
| GET / POST | `/api/v1/tokens` | publisher | Create: `{ name, scopes?: ["publish"], expiresInDays? }` → token shown once |
| DELETE | `/api/v1/tokens/:id` | publisher | Revoke |
| GET / POST | `/api/v1/users` | admin | Create local account: `{ email, password, role, name? }` |
| PATCH | `/api/v1/users/:id` | admin | `{ role?, status?: "active" \| "disabled", password? }` |

### Catalogue

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/apps` | viewer | `?type= &q= &os= &arch= &mine=1`. Each item has `match` (the file for this device), `platforms`, rating, installs, likes. Matching apps first |
| POST | `/api/v1/apps` | publisher | `{ slug, name, type, summary, description?, category?, homepage? }` |
| GET | `/api/v1/apps/:slug` | viewer | Listing, screenshots, releases with files, `match`, rating histogram, install stats (30 days), likes, your review |
| PATCH | `/api/v1/apps/:slug` | owner / admin | `{ name?, summary?, description?, category?, homepage? }` |
| DELETE | `/api/v1/apps/:slug` | owner / admin | Archives the app |
| POST | `/api/v1/apps/:slug/icon` | owner / admin | Multipart image |
| POST | `/api/v1/apps/:slug/screenshots` | owner / admin | Multipart, one or more images |
| DELETE | `/api/v1/apps/:slug/screenshots/:id` | owner / admin | |
| POST | `/api/v1/apps/:slug/releases` | owner / admin | Multipart: `version`, `channel?`, `notes?`, `os?`, `arch?`, `os:<file name>?`, `arch:<file name>?`, then `files`. Returns `{ id, version, state }` |
| GET | `/download/:fileId` | viewer | Streams the file and counts the install |
| GET | `/media/screenshot/:id`, `/media/icon/:slug` | viewer | Images |

### Review

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/releases?state=in_review` | admin | Review queue |
| POST | `/api/v1/releases/:id/approve` | admin | Publish |
| POST | `/api/v1/releases/:id/reject` | admin | `{ note }` shown to the publisher |
| POST | `/api/v1/releases/:id/yank` | admin | Withdraw a published release |

### Ratings, reviews, likes and statistics

| Method | Path | Who | Notes |
| --- | --- | --- | --- |
| GET | `/api/v1/apps/:slug/reviews` | viewer | `?page=` (20 per page) |
| PUT / DELETE | `/api/v1/apps/:slug/review` | signed in | `{ rating: 1–5, body? }`; one review per person; owners can't review their own app |
| DELETE | `/api/v1/reviews/:id` | admin | Moderation |
| PUT / DELETE | `/api/v1/apps/:slug/like` | signed in | |
| GET | `/api/v1/stats` | admin | Totals, installs per day (30 days), by platform, top apps |
