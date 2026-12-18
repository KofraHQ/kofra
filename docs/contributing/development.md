# Development

## Requirements

- Node.js 22 or newer.
- On Linux, `slapd` (OpenLDAP) to run the directory sign-in tests against a real server. Without
  it they're skipped.

## Run it

```bash
git clone https://github.com/vineetjk/kofra && cd kofra
npm ci
npm run dev:demo      # http://localhost:8080 with sample data; reloads on change
```

The web UI is plain HTML, CSS and ES modules served from `apps/web/public`; there's no build step,
so refresh the browser after a change.

## Commands

| Command | What it does |
| --- | --- |
| `npm run dev:api` | Server with automatic reloads, empty store |
| `npm run dev:demo` | The same, with sample apps |
| `npm test` | API, sign-in, publishing, catalogue, AI and telemetry tests (Vitest) |
| `npm run typecheck` | TypeScript checks for every package |
| `npm run build` | Self-contained server in `dist/kofra` |
| `cargo test` in `apps/desktop-rs/src-tauri` | Kofra Desktop unit tests |
| `cargo tauri dev` in `apps/desktop-rs/src-tauri` | Run Kofra Desktop from source (see its README) |
| `npm run docs:dev` | This documentation site with live reload |

## Repository layout

| Path | Contents |
| --- | --- |
| `apps/api` | Server: REST API, sign-in, storage, telemetry, AI, CLI |
| `apps/web/public` | Web UI, plus the telemetry SDKs in `sdk/` |
| `apps/desktop-rs` | Kofra Desktop (Rust and Tauri) |
| `packages/schema` | Shared data rules (zod) |
| `packages/theme` | Theme tokens, contrast checks and the dark palette |
| `db/migrations` | SQL migrations, applied in order on start |
| `packaging` | `.deb` (systemd) and `.msi` (WiX and WinSW) builders |
| `deploy` | Dockerfile and Docker Compose |
| `integrations/github-action` | The publisher Action and `publish.sh` |
| `docs` | This site (VitePress) |

## Database changes

Add a new file in `db/migrations`, numbered after the last one (`0004_….sql`). Migrations run
once, in order, inside a transaction, and are recorded in `schema_migrations`. Never edit a
migration that has been released.

Tests use the embedded database in memory, so they need no setup.

## Pull requests

- Open an issue first for anything larger than a fix.
- Run `npm test` and `npm run typecheck`.
- Keep UI changes within the [UI rules](./ui-rules).
- Write user-facing text in plain language. Say what happened and what to do next.
