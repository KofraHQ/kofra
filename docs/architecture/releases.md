---
title: "Releases: publish, scan and review"
description: How a release goes from upload to live, and how staged rollouts and rollback work.
---

# Releases: publish, scan and review

Every release is uploaded to `POST /api/v1/apps/:slug/releases`: from the browser, the GitHub Action,
`publish.sh` or the MCP server. The upload carries a version, one or more files and, when the store asks for it, the
source code.

<div class="k-diagram"><svg viewBox="0 0 760 560" role="img" aria-label="How a release goes from upload to live" xmlns="http://www.w3.org/2000/svg"><defs><marker id="rel-a" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse"><path d="M0 0 L10 5 L0 10 z" class="k-arrow"/></marker></defs><g class="k-client"><rect x="60" y="20" width="300" height="72" rx="10"/><text x="210.0" y="46.0" class="k-t" text-anchor="middle">Upload</text><text x="210.0" y="63.0" class="k-s" text-anchor="middle">browser, CI or MCP:</text><text x="210.0" y="78.0" class="k-s" text-anchor="middle">files, version, source code</text></g><g class="k-core"><rect x="60" y="124" width="300" height="72" rx="10"/><text x="210.0" y="150.0" class="k-t" text-anchor="middle">Stored and checked</text><text x="210.0" y="167.0" class="k-s" text-anchor="middle">SHA-256 and platform worked out,</text><text x="210.0" y="182.0" class="k-s" text-anchor="middle">network check and SBOM</text></g><path d="M210.0 92 L210.0 122" class="k-line" marker-end="url(#rel-a)"/><g class="k-core"><rect x="60" y="228" width="300" height="72" rx="10"/><text x="210.0" y="254.0" class="k-t" text-anchor="middle">Scanning</text><text x="210.0" y="271.0" class="k-s" text-anchor="middle">only with source code</text><text x="210.0" y="286.0" class="k-s" text-anchor="middle">and scanning on</text></g><path d="M210.0 196 L210.0 226" class="k-line" marker-end="url(#rel-a)"/><g class="k-core"><rect x="60" y="332" width="300" height="72" rx="10"/><text x="210.0" y="358.0" class="k-t" text-anchor="middle">In review</text><text x="210.0" y="375.0" class="k-s" text-anchor="middle">the app type&#x27;s approval steps,</text><text x="210.0" y="390.0" class="k-s" text-anchor="middle">never by the publisher</text></g><path d="M210.0 300 L210.0 330" class="k-line" marker-end="url(#rel-a)"/><text x="250.0" y="319" class="k-l" text-anchor="middle">passes</text><g class="k-ok"><rect x="60" y="436" width="300" height="72" rx="10"/><text x="210.0" y="462.0" class="k-t" text-anchor="middle">Live</text><text x="210.0" y="479.0" class="k-s" text-anchor="middle">offered to everyone it&#x27;s</text><text x="210.0" y="494.0" class="k-s" text-anchor="middle">rolled out to</text></g><path d="M210.0 404 L210.0 434" class="k-line" marker-end="url(#rel-a)"/><text x="250.0" y="423" class="k-l" text-anchor="middle">approved</text><path d="M60 158 L30 158 L30 362 L58 362" class="k-line k-dash" marker-end="url(#rel-a)"/><path d="M60 262 L20 262 L20 466 L58 466" class="k-line k-dash" marker-end="url(#rel-a)"/><text x="16" y="540" class="k-l">Dashed: a step is skipped when the store doesn't need it</text><g class="k-bad"><rect x="450" y="228" width="290" height="72" rx="10"/><text x="595.0" y="254.0" class="k-t" text-anchor="middle">Needs fixes</text><text x="595.0" y="271.0" class="k-s" text-anchor="middle">the report and an email go to</text><text x="595.0" y="286.0" class="k-s" text-anchor="middle">the publisher, who sends fixed code</text></g><path d="M360 264 L448 264" class="k-line" marker-end="url(#rel-a)"/><text x="405" y="257" class="k-l" text-anchor="middle">fails</text><path d="M595 228 L595 56 L362 56" class="k-line" marker-end="url(#rel-a)"/><text x="640" y="140" class="k-l" text-anchor="middle">fixed code</text><g class="k-bad"><rect x="450" y="332" width="290" height="72" rx="10"/><text x="595.0" y="358.0" class="k-t" text-anchor="middle">Rejected</text><text x="595.0" y="375.0" class="k-s" text-anchor="middle">the reason is shown</text><text x="595.0" y="390.0" class="k-s" text-anchor="middle">to the publisher</text></g><path d="M360 368 L448 368" class="k-line" marker-end="url(#rel-a)"/><text x="405" y="361" class="k-l" text-anchor="middle">rejected</text><g class="k-ok"><rect x="450" y="436" width="290" height="72" rx="10"/><text x="595.0" y="462.0" class="k-t" text-anchor="middle">After it&#x27;s live</text><text x="595.0" y="479.0" class="k-s" text-anchor="middle">some people first and widen,</text><text x="595.0" y="494.0" class="k-s" text-anchor="middle">roll back, or withdraw</text></g><path d="M360 472 L448 472" class="k-line" marker-end="url(#rel-a)"/></svg></div>

## Step by step

1. **Upload.** The server streams each file to storage, works out its SHA-256 and its platform, and refuses a
   version that already exists. Published versions can't be replaced.
2. **Checks in the background.** Every file gets a [network check](/admin/review#network-check) that lists the internet addresses
   it may contact, and the release gets an [SBOM](/publish/sbom), sent by the publisher or made by Kofra from lock
   files.
3. **Code scan.** When the release has source code (from GitLab, SVN or a zip) and scanning is on, it goes to
   **Scanning**. Fortify (SSC with ScanCentral, on Demand, or `sourceanalyzer` on the server) or the built-in test
   scanner checks it against the store's pass rule. A failure sends the report and an email to the publisher, who sends fixed code without filling
   in the form again.
4. **Review.** If the app type's [approval flow](/admin/review#approval-flows) asks for it, the release waits in **In review** until
   each step is approved. Nobody can approve their own release, and a release can't be approved while its network
   check is still running.
5. **Live.** The release is published to everyone it's offered to.

A release skips the steps that don't apply: with no scan and no approval, it's live as soon as it's uploaded.

## States

| State | Meaning |
| --- | --- |
| `scanning` | Its source code is being scanned |
| `scan_failed` | The scan broke the store's pass rule; the publisher sees the report |
| `in_review` | Waiting for approval |
| `rejected` | A reviewer turned it down, with a reason |
| `published` | Live |
| `deprecated` | Still installable, but marked as old |
| `yanked` | Withdrawn by an admin; no longer offered |
| `rolled_back` | Taken out of use by a rollback to an earlier version |

## Staged rollouts and rollback

A new version can go to a share of people or to chosen teams first, then be widened from **Manage → Releases**. The
same people keep it as the share grows, and the app's owner always gets it. The app page, Kofra Desktop, the
extension gallery and the pip, APT and RPM feeds all follow the rollout.

**Roll back to this** takes every newer version out of use and makes an earlier one the newest again. **Release
again** undoes that. Each change is written to the audit log. See [Staged rollouts and rollback](/publish/rollouts).
