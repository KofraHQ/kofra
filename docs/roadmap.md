# Roadmap

A usable store ships at the end of Phase 1. Each phase ends at a gate: an exit check that
must pass on a fresh install.

| Phase | Scope | Exit gate |
| --- | --- | --- |
| 0. Foundations | Monorepo and CI, auth, first-run setup, theme tokens, storage drivers, multi-store-ready schema | A fresh install becomes a branded store in under 15 minutes with no config-file editing |
| 1. MVP store | Web publishing; adapters for generic files, Windows, Android APK, VSIX, Python; scanning and review; storefront and search; API tokens; CLI; GitHub Action | The same release published from the web and from CI gives identical results and audit entries |
| 2. Automation and AI | OIDC trusted publishing, release import, webhooks, MCP (local and remote), AI listing drafts, signer checks, provenance | A release goes from a laptop to the store through MCP with no browser |
| 3. Reach | Native feeds (PyPI, winget, F-Droid, Open VSX, APT, RPM), macOS / Linux / iOS / firmware adapters, OTA, staged rollout, SBOM and CVE alerts, VS Code companion | Users install with native tools only |
| 4. Scale | Multi-store mode, semantic search, analytics, adapter SDK, desktop and Android clients, Homebrew tap | Two stores on one deployment pass a security review |

## Phase 0 checklist

- [x] Monorepo, TypeScript, tests, CI
- [x] Shared domain schemas and `kofra.yaml` manifest
- [x] Theme tokens to CSS variables with WCAG contrast checks
- [x] PostgreSQL schema with `store_id` on every table
- [x] API: setup token, first-run setup, store settings, `/theme.css`
- [x] Docker Compose for a single VM
- [ ] Postgres-backed repository (the API currently uses an in-memory store)
- [ ] Sessions and passkeys
- [ ] Storage drivers (local disk, S3-compatible)
- [x] Web setup wizard with live theme preview
- [x] Storefront home with empty state and app types
