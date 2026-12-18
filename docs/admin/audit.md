# Audit log

The audit log records who signed in and what they changed, newest first. Admins, and people with the **See the audit
log** responsibility, open it under **Admin → Audit log**.

## What's recorded

| Area | Events |
| --- | --- |
| Sign-in | Sign-ins with how (password, directory, OpenID Connect, SAML, an app such as Kofra Desktop), failed sign-ins with the reason, sign-outs, device approvals, password changes and resets, API tokens created and revoked |
| People and teams | People added and changed, teams created, changed and deleted, members added and removed, roles created, changed, deleted and given |
| Apps | Apps created, changed, archived, featured, new icons and screenshots, telemetry keys and alerts, reviews removed |
| Releases | Releases published, approved, sent back and withdrawn, source code fetched, scans run again |
| Access | Access and developer requests made, withdrawn, approved, declined and revoked |
| Store and server | Store settings and branding, server settings (which keys changed, never their values), restarts, email, AI, source code and scanner settings, approval flows, announcements, audit log exports |

Each event has the person, the time, what it was done to, a few details and where it came from: **web** for the browser
and **api** for an API token. Passwords, tokens and secret settings are never recorded.

Events are only recorded for requests that succeed. A failed sign-in is the exception, so repeated attempts show up.

## Finding events

Filter by action (or a whole area, such as every sign-in event), by person, by words in the target or details, and by
date. **Load more** shows older events.

**Export CSV** downloads every event that matches the filters, up to 100,000 rows. Cells that a spreadsheet would read
as a formula are kept as text. Each export is itself recorded.

## API

`GET /api/v1/audit` and `GET /api/v1/audit.csv` take the same filters. See the
[API reference](/reference/api#audit-log).
