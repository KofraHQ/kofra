---
title: Code signing policy
description: How Kofra's Windows installers are signed, who can sign them, and what Kofra sends over the network.
---

# Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by [SignPath Foundation](https://signpath.org).

## What is signed

From the first release after the SignPath Foundation approves Kofra, the Windows installers of
each release are signed: the Kofra server installer (`.msi`) and the
Kofra Desktop installers (`.msi` and setup `.exe`). Earlier releases are not signed. They are built from this repository's source
by the GitHub Actions [release workflow](https://github.com/vineetjk/kofra/blob/main/.github/workflows/release.yml),
and every signing request is approved by hand before a release is published.

Only files built from Kofra's own source are signed. Third-party programs that ship inside an
installer, such as Node.js and WinSW in the server installer, keep their own publishers'
signatures and are not signed with Kofra's certificate.

## Team roles

- Committers and reviewers: [vineetjk](https://github.com/vineetjk)
- Approvers: [vineetjk](https://github.com/vineetjk)

Every change from someone outside this list, including pull requests, is reviewed by a committer
before it is merged. All team members use multi-factor authentication for GitHub and SignPath.

## Privacy policy

This program will not transfer any information to other networked systems unless specifically
requested by the user or the person installing or operating it.

Kofra Desktop and Kofra for VS Code only talk to the Kofra store that you point them at, including
when Kofra Desktop checks that store for its own updates. The Kofra
server only contacts the systems its administrator sets up, such as a mail server, a directory
(LDAP / Active Directory), object storage, GitLab, SVN or a code scanner. The optional telemetry
SDK sends usage and crash reports only to your own Kofra store. The [privacy page](./privacy) has the details.

## Reporting a problem

If you think a signed Kofra file is malicious or was not built from this repository, please report
it privately through [GitHub security advisories](https://github.com/vineetjk/kofra/security/advisories/new).
