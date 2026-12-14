# Finding and installing apps

## Discover

**Discover** is the store's front page:

- a **banner carousel** of featured apps (chosen by admins) or, if none are featured, the most
  popular;
- **app types** to jump to, such as *Windows apps* or *VS Code extensions*;
- shelves: **New**, **Popular this month**, **Made for** your device, **Top rated** and
  **Recently updated**.

The device chip at the top right shows what Kofra detected, for example *Windows · x64*.

## All apps

**All apps** lists everything, with filters for type and availability and a sort order.
**Best for my device** puts apps with a build for your device first. Use the device picker to
see the store as someone on another platform sees it, for example to send a Linux colleague the
right link.

## App pages

![An app page](../images/app-page.png){.shot}

- The **download button** offers the file for your device, with its name and size underneath.
- **Other downloads** lists every other file in the latest release.
- **Versions** (on the right) lists recent releases, each file's platform, size and SHA-256.
  The shield icon means the checksum is recorded; verify a download with
  `sha256sum <file>` (Linux), `Get-FileHash <file>` (Windows) or `shasum -a 256 <file>` (macOS).
- **What's new** shows the latest release's notes.

## Ratings, reviews and likes

Signed-in people can:

- **rate** an app from 1 to 5 stars and write an optional review. One review per person per
  app; send it again to edit it. Publishers can't review their own apps;
- **like** an app with the heart button.

Admins can remove reviews that break your organisation's rules.

## On a phone

The store works on phones and tablets. On Android, the download button offers the `.apk`.

## Kofra Desktop

If your organisation uses [Kofra Desktop](./desktop), the download button becomes **Install**:
the app is downloaded, checked and installed for you, and you're told when updates arrive.
