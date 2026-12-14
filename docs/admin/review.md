# Review queue

The review queue lets an admin check releases before people can install them.

## Review policy

Set it in **Admin → Settings → Access and review → Review before publishing**:

| Policy | What waits for review |
| --- | --- |
| **A new app's first release** (default) | The first release of each app. Later releases from the same app go live straight away |
| **Every release** | Every release from publishers |
| **Never** | Nothing |

Admins' own releases, from the browser or with their API token, are always published
immediately.

## Reviewing

**Admin → Review queue** shows each waiting release with the app, the publisher, the version,
what's new and every file with its platform, size and SHA-256.

- **Approve and publish** makes the release live.
- **Send back** rejects it with a reason, which the publisher sees next to the version on their
  **Manage** page. They fix it and upload a new version.

The sidebar shows how many releases are waiting.

## What to check

- The files are what the publisher says they are, for the platforms shown.
- The version and notes make sense.
- For a new app: the listing is clear and in the right category.

Download a file and compare its SHA-256 with the one shown before running it.

## Withdrawing a release

If a published release turns out to be bad, an admin can **Withdraw** it from the app's
**Manage** page. It disappears from the store, and the previous release becomes the latest
again. Its version number stays used.
