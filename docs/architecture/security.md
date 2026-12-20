---
title: Sign-in and security
description: How people sign in to Kofra, how access is decided, and how the server protects data.
---

# Sign-in and security

## Signing in

| Way | How it works |
| --- | --- |
| Store accounts | Email and password; passwords are stored as scrypt hashes |
| LDAP or Active Directory | The server checks the password against the directory; the username is the directory account |
| OpenID Connect | Entra ID, Okta, Keycloak, Google and others, with groups mapped to roles |
| SAML 2.0 | ADFS, Entra ID, Okta, Shibboleth and others, with groups mapped to roles |

The browser gets a session cookie that scripts can't read (`HttpOnly`, `SameSite=Lax`, and `Secure` over HTTPS).
Sessions last `KOFRA_SESSION_DAYS` (14 by default). The server keeps only a hash of each session and API token.

Kofra Desktop and Kofra for VS Code sign in with a password or in the browser through single sign-on, and get a
read-only token. CI pipelines and the MCP server use [API tokens](/publish/tokens) that a person makes for
themselves.

## Who can do what

- **Roles.** Admins run the store. Other people get responsibilities through [roles](/admin/people), such as
  reviewing releases, managing every app or seeing the audit log.
- **Apps.** Each app is open to everyone, limited to chosen teams, or available on request. The server checks this
  on every list, page and download.
- **Releases.** [Approval flows](/admin/review#approval-flows) decide who approves which kind of app. Nobody approves
  their own release.
- **Audit log.** Sign-ins, with how and from where, and changes across the store are recorded. Settings changes keep
  key names only, never values.

## How the server protects data

- **Secrets** that admins enter, such as the AI key, the GitLab token or the scanner's credentials, are encrypted
  with AES-256-GCM using `secret.key` or `KOFRA_SECRET`.
- **Requests.** Changes from the browser must come from the store's own address, so other sites can't make them.
  Pages can't be framed by other sites.
- **Limits.** Sign-ins, token requests, single sign-on returns, password changes and server updates are limited per
  address, and so are the package feeds and Kofra Desktop update files.
- **Outbound addresses.** GitLab, Fortify and the AI endpoint can't point at cloud metadata or link-local addresses.
- **Files.** Every file's SHA-256 is recorded at upload, and Kofra Desktop checks each download against it.
  Kofra Desktop updates only install with a valid signature.
- **Releases of Kofra itself** pass a security scan (leaked secrets, npm and Rust packages, the Docker image, open
  CodeQL alerts) before they're published.

See also [Privacy](/privacy) for what each part sends and keeps.
