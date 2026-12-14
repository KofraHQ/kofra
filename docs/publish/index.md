# Publish from the browser

You need the **Publisher** or **Admin** role. If you don't see **Publish an app** in the
sidebar, ask a store admin.

## 1. Create the app

**Publish an app** asks for the listing:

| Field | Notes |
| --- | --- |
| App name | e.g. *Fleet Flasher* |
| Short name | Used in links and by CI, e.g. `fleet-flasher`. Suggested from the name. **Can't be changed later** |
| Type | What kind of app it is. Sets the icon and where it's listed |
| One-line summary | Up to 140 characters; shown in lists and search |
| Description | What it's for, who should use it, anything people need before installing |
| Category, docs or homepage | Optional |

With the [AI assistant](/configure/ai) connected, **Draft with AI** writes the summary and
description from the name and your notes. See [AI writing help](./ai).

**Create and continue** opens the app's **Manage** page.

## 2. Upload a release

![Uploading a release](../images/publish-release.png){.shot}

Under **New release**:

1. Enter the **version**, for example `1.4.0`. Kofra suggests the next patch version.
2. Choose the **channel**: *Stable*, *Beta* or *Nightly*.
3. Write **what's new**: the changes people will notice.
4. Drop in the files, **one per platform**. For each file Kofra shows the platform and CPU it
   [detected from the name](./platforms); change them if needed, or remove a file.
5. Choose **Upload release**.

The release is either **Live** straight away or **In review**, depending on the store's
[review policy](/admin/review). If an admin sends it back, you'll see *Rejected* and their
reason next to the version.

::: tip Versions are permanent
Once published, a version's files can't be replaced. To fix a mistake, publish a new version.
An admin can withdraw a bad one.
:::

## 3. Make the listing look good

On the same page:

- **Screenshots:** PNG, JPEG or WebP, up to 10 MB each. The first one leads the gallery. Add
  alt text so people using screen readers know what they show (the AI assistant can write it).
- **Icon:** square, at least 256 × 256 pixels. Without one, the app gets a coloured tile.
- **Listing:** edit the name, summary, description, category and link at any time.

## 4. Watch how it's doing

- **Install counts** and **ratings** show on the app page.
- With the [telemetry SDK](/telemetry/) in your app, **Insights** shows live usage, versions in
  use and crash reports.

## Managing your apps

**My apps** lists the apps you own (admins see all apps) with their latest version, status,
installs and rating, and links to **Insights** and **Manage**.

| Task | How |
| --- | --- |
| Publish from CI instead | [Publish from CI](./ci) |
| Give a colleague access | Ask an admin. Apps have one owner; admins can manage every app |
| Remove an app | An admin or the owner can archive it from the API (`DELETE /api/v1/apps/:slug`). Archived apps disappear from the store but are kept in the database |
