# The Insights console

Every app has an **Insights** page, for its owner and for admins. Open it from **My apps**
(the chart icon), from the app's **Manage** page, or from the app page's **Insights** button.

![The Insights page](../images/insights.png){.shot}

## Top of the page

- **Time range:** 24 hours (hourly points), 7 days or 30 days (daily points).
- **Live** shows while the page is connected to the live stream.
- **Key figures:** active now, users, sessions, crash-free sessions and errors. See
  [what the numbers mean](./#what-the-numbers-mean). Crash-free sessions turn amber below 99%
  and red below 95%.

## Panels

| Panel | Shows |
| --- | --- |
| **Activity** | Sessions (with a fill), users (dashed) and errors plus crashes over the period |
| **Versions** | The 8 versions with the most users, their users and crashes. Use it to see how fast people move to a new release, and whether a version crashes more |
| **Platforms** | Users per operating system |
| **Top events** | Your 10 most frequent `track` events, with counts and distinct devices |
| **Live** | Events as they arrive: sessions, your events, errors and crashes, with version and OS |

## Installs

The **Installs** panel counts downloads from the store, so it works whether or not the app sends
telemetry. It follows the time switch at the top of the page, like the rest of Insights: **24 hours**
(hourly bars), **7 days**, **30 days**, **90 days** or **1 year** (weekly bars). Usage and errors only
go back as far as the store keeps raw telemetry (90 days by default); installs go back a full year.
For the range you pick it shows:

- installs in the range, the people who installed it while signed in, and installs of all time;
- installs over time;
- **By version:** installs and people for each version, with its share. A version that's no
  longer published is labelled, such as *yanked* or *deprecated*;
- **By platform:** the share of installs per operating system.

**Export CSV** downloads the range with one row per day, version and platform:
`date,version,platform,installs,people`.

## Issues

Errors and crashes are grouped into [issues](./#issues). Each row shows whether it's an error
or a crash, the title, the first stack frame, how many times it happened, on how many devices,
and when and in which version it was last seen.

Select an issue to see:

- when and in which version it was first and last seen;
- how often it happened in each version;
- the stack trace;
- the 20 most recent reports, with version, platform and message.

Then:

| Action | Effect |
| --- | --- |
| **Mark resolved** | Moves it to *Resolved*. If it happens again it reopens by itself, so you'll know if a fix didn't work |
| **Ignore** | Moves it to *Ignored*; it stays there even if it happens again |
| **Reopen** | Moves it back to *Open* |

The **Open / Resolved / Ignored** switch above the list filters by status.

## Connect your app

The bottom of the page has the app's **ingest key** with **Copy** and **Replace key**, and
ready-to-paste snippets for JavaScript, Python and HTTP with your store's address and key filled
in.

## Who can see it

Only the app's owner and admins. Members can't see telemetry, and other publishers can't see
yours.
