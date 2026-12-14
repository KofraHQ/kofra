# Introduction

Kofra is a self-hosted, white-label app store. An organisation, a team, a college or a
community runs its own copy, publishes its software into it, and everyone installs from one
trusted place.

![An app page in Kofra](../images/app-page.png){.shot}

## The problem it solves

Internal tools tend to travel as chat attachments, links in old emails and folders on a shared
drive. Nobody is sure which version is current, which file is for their machine, or whether
it's safe to run. Public app stores don't help with software that must stay inside your network.

Kofra gives you:

- **One catalogue** of every app and every version, with who published it, when, and the
  SHA-256 checksum of every file.
- **Device-aware downloads.** Kofra works out each visitor's operating system and CPU and offers
  the matching installer first: the `.msi` on Windows, the `.deb` on Ubuntu, the `.apk` on
  Android.
- **Publishing that fits your pipeline.** Upload in the browser, or publish from GitHub Actions,
  GitLab, Jenkins or any script.
- **Control.** Roles, an optional review queue, and sign-in through your LDAP or Active
  Directory.
- **Feedback from the field.** Ratings and reviews from colleagues, and live usage and crash
  reports from apps that include the telemetry SDK.

## What's in the box

| Part | What it is |
| --- | --- |
| **Kofra server** | One process with the web store, the REST API and a built-in PostgreSQL database. Ships as a `.deb`, an `.msi`, a container image or a self-contained folder. |
| **Web store** | Discover, app pages, publishing, the Insights console and admin pages. Works on phones and in dark mode. |
| **Kofra Desktop** | Optional app for Windows, Linux and macOS that installs and updates apps from the store in one click. |
| **Publisher Action** | A GitHub Action and a portable shell script for publishing from CI. |
| **Telemetry SDKs** | Small, dependency-free SDKs for JavaScript and Python, plus a plain HTTP endpoint for everything else. |

## Who does what

| Role | Typical person | Can |
| --- | --- | --- |
| **Member** | Everyone in the organisation | Browse, download, rate, review and like apps |
| **Publisher** | Developers and teams who ship tools | Everything a member can, plus create apps, upload releases, use API tokens and see their apps' telemetry |
| **Admin** | Whoever runs the store | Everything, plus review releases, feature apps, manage people and change settings |

## Next steps

- Try it on your laptop in two minutes: [Quick start](./quick-start).
- Learn the vocabulary used throughout these docs: [Concepts](./concepts).
- Put it on a server: [Installation](/install/).
