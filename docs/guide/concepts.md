# Concepts

## Store

One Kofra server hosts one **store**. The store has a name, a short name, a description, a
brand colour and its **policies**: whether people must sign in to browse, when releases need
review, and the largest file that can be uploaded.

## App

An **app** is anything people install or download. It has:

| Field | Notes |
| --- | --- |
| Name | Shown everywhere, e.g. *Fleet Flasher* |
| Short name (slug) | Used in links and by CI: `/apps/fleet-flasher`. Lowercase letters, numbers and dashes. Can't be changed later |
| Type | Windows, macOS, Linux, Android, iOS, VS Code, Python, Firmware, Web app, MCP server, Extension or File. Sets the icon and filters |
| Summary | One sentence for lists and search (up to 140 characters) |
| Description | The full text on the app page |
| Category, homepage | Optional |
| Icon and screenshots | Optional; apps without an icon get a coloured tile picked from the short name |
| Owner | The publisher who created it. Owners and admins can manage it |

## Release

A **release** is one version of an app, for example `4.2.0`. It has:

- a **channel**: `stable` (the default), `beta` or `nightly`;
- **what's new** text;
- one or more **files**;
- a **state**: `in_review`, `published`, `rejected`, `yanked` (withdrawn) or `deprecated`.

Published versions are **immutable**: you can't replace a version's files. To fix a problem,
publish a new version. An admin can withdraw a bad one.

The **latest** release of an app is the newest published release.

## File

Each file in a release has a **platform** (OS and CPU), a size and a SHA-256 checksum. Kofra
works the platform out from the file name (`-x64.msi` is Windows x64, `_arm64.deb` is Linux
ARM64). See [Platform detection](/publish/platforms).

## Matching

When someone opens the store, Kofra works out their device from the browser's client hints and
user agent. For each app it picks the best **match**: the file for that OS and CPU, then a file
for that OS and any CPU, then a file for any platform. The match drives the download button,
the *Made for your device* shelf and the sort order of **All apps**. People can override the
detected device.

## Review

The store's **review policy** decides when a release waits for an admin:

| Policy | Waits for review |
| --- | --- |
| A new app's first release (default) | Only the first release of each app |
| Every release | All releases |
| Never | Nothing; releases are published immediately |

Admins' own releases are always published immediately.

## Roles

`member` → `publisher` → `admin`, each including the one before. See
[People and roles](/admin/people).

## Telemetry

Apps can report **sessions**, **events**, **errors** and **crashes** to the store with a
per-app **ingest key**. Errors and crashes are grouped into **issues**. Owners and admins see
it all on the app's **Insights** page. See [Telemetry](/telemetry/).

## Featured apps

Admins can **feature** an app. Featured apps lead the banner carousel at the top of Discover,
with an optional headline and colour. See [Featuring apps](/admin/featuring).

## Announcements

Admins can post **announcements**: news or app updates that pop up once for each person, in
the browser and in Kofra Desktop. See [Announcements](/admin/announcements).
