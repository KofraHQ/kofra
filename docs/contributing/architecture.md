# Target architecture

> **Status.** This is the longer-term design. For how Kofra works today, with diagrams, see
> [Architecture](/architecture/). Today Kofra runs as one process: uploads go to the
> API (multipart) and are stored on local disk, checks are limited to platform detection and
> admin review, and there is no separate worker or adapter sandbox yet. The [MCP server](/publish/mcp) runs on the
> publisher's computer and calls the REST API with an API token, rather than as a remote `/mcp` endpoint. See
> [the roadmap](/roadmap) for what is built.

Kofra puts three front doors (web, CI, MCP) on one public API. A single processing worker
runs every upload through the same checks before it reaches the published bucket.

## Principles

1. **API-first.** The web UI, CLI, GitHub Action and MCP server are all clients of one
   public REST API (`/api/v1`). There are no private endpoints.
2. **One pipeline.** Whatever the front door, a release passes the same states, checks and
   audit log.
3. **Adapters, not special cases.** Knowledge of each file format lives in a sandboxed
   adapter (a container image plus `adapter.yaml`).
4. **Untrusted by default.** Uploads are hostile until scanned; parsing runs with no
   network.
5. **AI suggests, people decide.**
6. **Native installs where possible.** winget, pip / uv, F-Droid, VS Code and friends.

## Components

| Component | Role |
| --- | --- |
| API service | REST `/api/v1`, OAuth issuer, remote MCP `/mcp`; hands out presigned upload URLs and never carries file bytes |
| Quarantine bucket | Where uploads land first |
| Processing worker | Verify hash, inspect, scan, SBOM, provenance, policy decision, publish, rebuild feeds |
| Adapter sandbox | One container per format, no network, read-only input |
| Published bucket + CDN | Files and signed feed indexes |
| PostgreSQL | Apps, releases, listings, audit log, job queue, vector search |
| Key store | Signs feed indexes and `SHA256SUMS` |
| AI gateway | OpenAI-compatible; self-hosted or cloud models; drafts only |

## Release states

`draft` → `processing` → `in_review` (when policy asks) → `published` → `deprecated` or
`yanked`. A failed check moves a release to `rejected`; `scheduled` holds an approved
release until a set time. The allowed transitions live in
`packages/schema/src/release.ts`.

## Tenancy

Single-store by default. Every table carries `store_id`, so multi-store mode (one
deployment, many stores, isolated with row-level security) is a feature flag later, not a
migration.

## Publishing manifest

Repositories describe their releases in `kofra.yaml`. The CLI, GitHub Action, GitLab
component and MCP tools all read it. Its schema is `packages/schema/src/manifest.ts`.

```yaml
store: https://apps.example.com
app: acme-editor
channel: stable
version: from-tag
artifacts:
  - { path: dist/*.msi, os: windows, arch: x64 }
  - { path: dist/*.deb, os: linux, arch: amd64 }
release_notes: changelog
listing:
  dir: .kofra/listing
  ai: fill-missing
attestation: auto
```
