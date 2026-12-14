# Kofra

**Your own app store, on your own servers. Publish once, everyone gets it.**

Kofra is an open-source, self-hostable, white-label app store. Any company, community,
college or product team can run its own copy, brand it as its own, and use it as the one
trusted place for every app it makes: Python scripts, Windows tools, VS Code extensions,
mobile apps, firmware and more.

The name comes from *coffer*, a strongbox for valuables, and *Koffer*, the German and Dutch
word for a suitcase.

## Why

Teams share their own software the messy way: builds sent over chat or email, links that
expire, nobody sure which version is the latest, and files leaving the organisation. Kofra
gives every group a store it controls:

- **One trusted place**: every app, every version, checksums and provenance shown.
- **Publish once**: from the browser, from CI (OIDC, no stored secrets) or from an AI
  assistant through MCP.
- **Stays in-house**: runs on your servers; AI features are optional and work with local
  models.
- **Any app type**: format support lives in sandboxed adapters, not in the core.
- **White-label**: logo, colours, fonts and layout are set in a first-run wizard, with no
  rebuild.

## Repository layout

```text
apps/
  api/            REST API, first-run setup, theme service (Fastify, TypeScript)
packages/
  schema/         shared domain schemas (Zod): apps, releases, artifacts, kofra.yaml
  theme/          design tokens -> CSS variables, contrast checks
db/
  migrations/     PostgreSQL schema
deploy/
  compose/        Docker Compose for a single-VM install
docs/             architecture and decisions
```

Planned next: `apps/web` (storefront, publisher console, setup wizard), `apps/worker`
(processing pipeline), `adapters/`, `cli/` (Go CLI and local MCP server) and
`integrations/` (GitHub Action, GitLab component, VS Code companion).

## Getting started

Requirements: Node.js 22+.

```bash
npm install
npm test            # run all tests
npm run dev:api     # start the API on http://localhost:8080
```

On first start the server prints a link with a one-time **setup token**. Open it to run the
setup wizard: name the store, pick its brand colour (with a live preview) and create the admin
account.

To explore with sample apps in the catalogue:

```bash
KOFRA_DEMO=1 npm run dev:api
```

The UI is plain HTML, CSS and ES modules in `apps/web/public`, served by the API. Design rules:

- Colours, fonts and radii come from the store theme as `--kofra-*` CSS variables
  (`/theme.css`); components never hard-code brand colours.
- One typeface (Geist, bundled), a 4px spacing grid and a fixed type scale.
- Hairline borders rather than shadows; the brand colour marks primary actions, focus and the
  current location only.
- Every theme is checked against WCAG 2.2 AA, and the dark palette is derived to pass.
- Nothing is loaded from outside the store: fonts and icons (Lucide) ship with Kofra.

## Status

Phase 0 (foundations) is in progress. See [docs/roadmap.md](docs/roadmap.md).
