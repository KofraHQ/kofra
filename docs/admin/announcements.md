# Announcements

Announcements tell people about something new: an app they should install, an update, or a
change to the store. Each announcement pops up **once** for each person, the next time they
open the store, in the browser and in [Kofra Desktop](/use/desktop).

![An announcement popup](../images/announcement.png){.shot}

## Write one

**Admin → Announcements → New announcement**. The preview on the right shows exactly what
people will see.

![Writing an announcement](../images/announcement-editor.png){.shot}

| Field | Notes |
| --- | --- |
| Type | **News**, **Update** or **Important**. Important ones are marked in amber and shown before the others |
| Title | Up to 120 characters. Say what happened: *Fleet Flasher 4.2 is out*, not *New update* |
| Message | Optional, up to 4,000 characters. A blank line starts a new paragraph, lines starting with `- ` become a list, and web addresses become links |
| App | Optional. Shows the app with its icon and latest version, and adds a **View *app*** button |
| Button | Optional text and link for the main button, e.g. *Read the guide* → `https://wiki.example.com/…` or a store page like `/apps/my-tool`. Replaces the app button |
| Who sees it | **Everyone**, **Publishers and admins**, or **Admins only** |
| Starts | **Now**, or **Later** at a date and time you choose |
| Ends | **Never**, or **On a date**. After that it no longer pops up |

Choose **Publish** (or **Schedule** for a later start).

## Announce a release

On any app's page, admins see **Announce** next to **Feature**. It opens a new announcement
already filled in: type *Update*, the app, the title *&lt;App&gt; &lt;version&gt; is out*, and
the release's *what's new* as the message. Adjust it and publish.

## What people see

- The popup appears after the store loads. If there are several, they come one after another
  (*1 of 3*), important ones first, then newest first. At most five are shown at a time.
- **Close**, **Got it**, **Next**, the × button, Escape or the main button all mark it as seen.
  It won't appear again for that person, on any device.
- Kofra Desktop checks for new announcements every 30 minutes while it's open.
- If the store allows browsing without signing in, visitors' "seen" state is kept in their
  browser instead.
- The admin who writes an announcement doesn't get it as a popup.

## Managing announcements

The list shows each announcement's audience, status (**Live**, **Scheduled** or **Ended**),
when it shows, and how many people have seen it out of everyone it's meant for.

| Action | Effect |
| --- | --- |
| **Edit** | Change anything. People who already closed it won't see it again, even after edits; publish a new announcement for a real change |
| **End now** | Stops it popping up. It stays in the list |
| **Delete** | Removes it and its "seen" records |

## Good announcements

- One announcement, one thing. People read the title and decide in a second.
- Use **Important** sparingly: outages, a move to a new address, a security update to install.
  If everything is important, nothing is.
- Set an end date for anything time-bound ("maintenance on Saturday").
