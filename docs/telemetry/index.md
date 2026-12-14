# Telemetry and crash reports

Apps you publish can report how they're used and when they fail, straight to your Kofra store.
App owners and admins watch it on the app's **Insights** page: active devices, sessions,
crash-free rate, versions in use, platforms, your own events, a live feed, and crashes grouped
into issues.

![The Insights page](../images/insights.png){.shot}

It's built in: no third-party service, and the data stays on your server.

## How it works

```
your app ── SDK ──► POST /ingest/v1/events  (x-kofra-key: kti_…) ──► Kofra ──► Insights
```

1. On the app's **Insights** page, choose **Create an ingest key**. Each app has its own key,
   `kti_…`.
2. Add an SDK to your app, or send JSON over HTTP, with the store address and the key.
3. Ship the app. Events appear on **Insights** within seconds.

The ingest key can **only send** data for that one app. It can't read anything or touch the
store, so it's safe to ship inside the app. If it's abused, **Replace key** on the Insights page
stops the old one at once (versions using it stop reporting).

## SDKs

| Platform | How |
| --- | --- |
| Browsers, Node.js, Electron | [JavaScript SDK](./javascript): one file, no dependencies |
| Python 3.8+ | [Python SDK](./python): one file, standard library only |
| .NET 6+ | [.NET SDK](./dotnet) |
| C++17 | [C++ SDK](./cpp) |
| Anything else: Go, Java, PowerShell, firmware gateways | [HTTP API](./http): one JSON POST |

The SDKs come with your store: `https://<your store>/assets/sdk/kofra-telemetry.js`,
`kofra_telemetry.py`, `kofra-telemetry.cs` and `kofra_telemetry.hpp`. Copy the one you need into your project.

## What gets sent

Every event has a **type**:

| Type | Sent | Example |
| --- | --- | --- |
| `session` | Once when the app starts (the SDKs do this in `init`) | |
| `event` | When you call `track` | `track("report.exported", { rows: 1200 })` |
| `error` | A handled error you report | `captureException(err)` |
| `crash` | An unhandled error that ends the app (the SDKs catch these) | |

…and context added by the SDKs: app **version**, **os**, **arch**, a random **device ID**, a
random **session ID**, and a timestamp. See the [event format](/reference/events).

## What the numbers mean

| Number | Definition |
| --- | --- |
| **Active now** | Devices that sent anything in the last 5 minutes |
| **Users** | Distinct device IDs in the period |
| **Sessions** | `session` events in the period |
| **Crash-free sessions** | Share of sessions with no `crash`: 1 − (sessions with a crash ÷ sessions) |
| **Errors** | `error` events (handled errors) in the period |

Periods are the last 24 hours, 7 days or 30 days.

## Release health

The **Release health** table on Insights shows each version that reported in the chosen period, newest
first: its share of the people using the app (adoption), sessions, **crash-free sessions** and
**crash-free users**, and how many new issues first appeared in that version. Use it after a release to
see whether people are moving to it and whether it crashes more than the one before. The same numbers
are at `GET /api/v1/apps/:slug/telemetry/releases?range=7d`.

Crash-free sessions is `1 − crashed sessions ÷ sessions`, and crash-free users is `1 − users who
crashed ÷ users`. Both need the SDK's `init`, which sends a session event on start. A version with no
session events shows a dash instead of a misleading 100%.

## Issues

Errors and crashes are grouped into **issues** so one bug shows once, however many times it
happens. Two reports are the same issue when they share:

- the type (`error` or `crash`) and the error name, e.g. `TypeError`;
- the message, with numbers, hex values and UUIDs ignored (so *Port 5 not responding* and
  *Port 7 not responding* group together);
- the first frame of the stack trace (file and function, without line numbers).

An issue becomes a crash if any of its reports is a crash. See
[The Insights console](./console) for working with issues.

## Alerts

The app's owner gets an email when a new kind of crash or error shows up, or when one marked
resolved comes back. It needs [email](/configure/email) to be set up. To keep a bad release from
flooding an inbox, there's at most one email per app every ten minutes, listing up to five problems.
Turn it off with **Email me when something new goes wrong** on the app's Insights page.

## Privacy

- The device ID is a **random UUID** made on first run. It isn't derived from the hardware, the
  user or the network.
- The SDKs send nothing until you call `init`, and nothing about the person using the app.
  Don't put names, emails or other personal data in event names, messages or properties.
- Error messages and stack traces can contain file paths, which may include user names. Strip
  them in your app before reporting if that matters to you.
- The data stays in your Kofra database. It's visible only to the app's owner and admins.
- Raw events are deleted after the store's retention period, 90 days by default. An admin can
  change it under **Settings → Access and review → Keep app telemetry for**, or set it to 0 to keep
  everything. Grouped issues and their totals stay after their events are gone, but an old issue's
  recent-events list will be empty.

Tell the people using your app that it reports usage and crashes, as your organisation's policy
requires. A common pattern is a setting that skips `init` when telemetry is turned off.

## Limits

| Limit | Value |
| --- | --- |
| Events per request | 100 |
| Request body | 512 KB |
| Events per app per minute | 1,200 (then `429`) |
| Timestamps accepted | Up to 24 hours in the past and 1 minute in the future; others are set to the arrival time |
| Field sizes | name 200, message 4,000, stack 16,000 characters. See [event format](/reference/events) |
