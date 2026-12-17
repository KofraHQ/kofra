# Store settings and branding

**Admin → Settings** holds everything about the store that you can change without restarting. On
wide screens, a column on the right lists the sections so you can jump to one, and shows the main
settings at a glance: whether sign-in is needed to browse, how apps are reviewed, and whether
directory sign-in, email and the AI assistant are on.

## Store

| Setting | Notes |
| --- | --- |
| Store name | Shown in the sidebar, the browser tab and the sign-in page |
| Description | Shown under the greeting on Discover |
| Support email | Optional contact address |
| Footer credit | A small "Built with love by Kofra" line at the bottom of every page. Untick it to hide it |

## Logo

Upload your own logo under **Settings → Logo**. PNG, JPEG, WebP and SVG work, up to 512 KB. It can be any shape, up to 8 times wider than it is tall.

- **Square or tall logos** sit beside the store name in the sidebar and on the sign-in page.
- **Wide logos**, such as a wordmark, replace the name. The store name is still used for the tab title and for screen readers.
- The logo is also the browser tab icon.

Use a transparent background so the logo works in light and dark mode. SVGs that contain scripts are refused. To go back to the Kofra mark, choose **Remove**.

## Appearance

Start from a **preset**, then change anything. There are six flat brand colours: Amber (the Kofra default), Blue,
Indigo, Teal, Green and Graphite. Each one works in light, dark and system mode and keeps text and buttons readable.
To use a gradient, pick a preset and switch on **Use a gradient for the brand**. The preview above the controls shows
your changes before you save.

| Setting | Notes |
| --- | --- |
| Colours | Brand (primary buttons, links, the current page, focus rings), accent, background, surface (cards), text and secondary text. Dark mode is worked out from these, using a lighter brand shade where needed |
| Gradient | Optional. A start, an optional middle and an end colour, and an angle. Used for primary buttons, the store mark and banners. Button text is white or near-black, whichever reads better across the whole gradient |
| Mode | Light, Dark, or System (follows each person's device). People can still switch for themselves |
| Density | Comfortable or Compact |
| Corners | 0 (square) to 20 px |

Kofra checks text, links and button text against WCAG AA as you edit, including along the gradient, and says which
pairs are hard to read. Every preset passes.

## Access and review

| Setting | Notes |
| --- | --- |
| Require sign-in to browse and download | On by default. Turn it off to let anyone who can reach the store browse and download; publishing still needs an account |
| Review before publishing | For app types without an approval flow. See [Approvals and approval flows](./review) |
| Largest file people can upload | In MB. Also raise your proxy's body limit ([HTTPS](/configure/https)) |
| Keep app telemetry for | Days to keep usage events, errors and crash reports. 90 by default; 0 keeps everything. Cleaned up daily. See [Telemetry](/telemetry/) |

## Sign-in

Shows which sign-in methods are on. LDAP is configured in the server settings; see
[LDAP and Active Directory](/configure/ldap).

## File storage

Where uploaded files are kept. See [Storage](/configure/storage).

## Discover banners

Turn the banners Kofra makes for featured and newly launched apps on or off, and add your own. See
[Featuring apps](./featuring).

## Developer application

The questions people answer when they apply to publish. The standard questions are:

| Question | Type | Asked by default |
| --- | --- | --- |
| App or tool name | Short answer | Yes, required |
| What does it do, and who is it for? | Paragraph | Always, and always required |
| Team that owns it | Short answer | Yes, required. Filled in from the person's profile |
| Where does it run? | Several choices | Yes, required |
| Source code repository | Link | Yes, required |
| Source code as a file | File upload (.zip, .tar.gz or .7z) | No |
| Support contact | Email | Yes, optional |

Switch a question on or off, mark it required, change its wording or choices, or reorder it.
**Add a question** adds your own, up to 15 in all: short answer, paragraph, link, email, one
choice, several choices or a file. To collect the source code as an archive instead of a link,
switch on **Source code as a file** and, if you like, switch off **Source code repository**.
Uploaded files count against the store's largest upload size, are kept in the store's file
storage, and can only be downloaded by the applicant and by people who review developer requests.

Applications already sent keep the questions they were asked. **Use the standard questions** puts
the list back as it was.

## Email

Connect a mail server so Kofra can email people. See [Email](/configure/email).

## AI assistant

Connect, test or turn off the AI endpoint. See [AI assistant](/configure/ai).
