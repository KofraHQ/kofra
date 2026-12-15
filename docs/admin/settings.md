# Store settings and branding

**Admin → Settings** holds everything about the store that you can change without restarting.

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

Start from a **preset**, then change anything. Presets come in flat colours (Amber, Ocean, Forest, Berry, Graphite,
Midnight) and gradients (Sunset, Aurora, Twilight, Lagoon, Ember, Meadow, Peach, Nebula). Some start in dark mode. The
preview above the controls shows your changes before you save.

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

## AI assistant

Connect, test or turn off the AI endpoint. See [AI assistant](/configure/ai).
