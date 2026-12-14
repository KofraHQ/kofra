# Kofra UI rules

Each rule has a reason. When a new screen needs something these rules don't cover, add a rule
here first, then build it.

## Type

One typeface, Geist, so there is nothing to mix up. Geist Mono is only for things people copy or
compare character by character: versions, file names, checksums, keys, event names and code.

| Weight | Used for | Why |
| --- | --- | --- |
| 400 | Reading text, descriptions, metadata, numbers in tables | Most text is read, not scanned. Regular weight is easiest to read. |
| 500 | Buttons, links, nav items, tabs, labels, badges, and the name of an item (app, person, file) | These are what people look for when scanning a list or form. Medium weight makes them findable without shouting. |
| 600 | Headings (page, section, card) and a card's one headline figure (a KPI, the big rating) | Headings set out the page. There should be few of them on screen. |

Nothing is bold (700). A bare `<b>` or `<strong>` renders at 500, so stray emphasis can't creep
in.

Sizes come from one scale: 12, 13, 14, 16, 18, 20, 24 and 30px. Body text is 14px. Metadata is
12-13px.

## Text colour

| Token | Used for | Why |
| --- | --- | --- |
| `text` | Content: names, values, body copy | The thing people came to read. |
| `muted` | Supporting text: descriptions, timestamps, counts, help, table headers | It must step back without becoming hard to read. It is checked at 4.5:1 or better on every surface. |
| `subtle` | Placeholders, disabled text, decorative icons | It is below 4.5:1, so it never carries information. |

## Colour

- **Brand colour** (the store's own) marks one primary action per area, the current location,
  selection, focus rings, and the main data series in a chart. Anything else in brand colour would
  compete with the action that matters. Other actions are secondary (outlined) or ghost buttons.
- **Status colours** mean status and nothing else. Green is live, active, on, or success. Amber
  is a warning: an error or a "needs attention" state. Red is a crash, a failure, rejected, or
  withdrawn. Blue is informational. A plain attribute such as a release channel ("beta") is a
  neutral badge, because it isn't a state.
- **Thresholds, not decoration.** A number is coloured only when it needs attention. For example,
  crash-free sessions are neutral at 99% or more, amber from 95% to 99%, and red below 95%.
- **Amber stars and rose hearts.** People read these colours as ratings and likes everywhere, so
  they are fixed tokens (`--c-rating`, `--c-like`) and are used for nothing else.
- **App colours.** Each app without an icon gets one of eight gradients, picked from its slug.
  The colour is the app's identity, like an app icon. The colour of a featured banner, and the
  wash behind an app page, come from the same place.
- **AI has no colour of its own.** AI features are marked by the sparkles icon and otherwise look
  like the rest of the UI. A purple "AI" palette would compete with the store's brand colour.
- **Charts.** The headline series uses the brand colour with a soft fill. Context series are
  neutral and dashed. Errors use the danger colour.

## Shapes and sizes

- **Controls.** Inputs and buttons are 36px tall (32px when small, 40px when large).
- **Badges.** Badges are 22px tall with 8px padding, 12px text at weight 500, a 12px icon or a
  6px dot, and are fully round. Every badge on every page uses this one size, so rows line up.
- **Chips.** Filter chips and the device chip are 32px tall and fully round, to match small
  buttons.
- **Cards and inputs.** Cards use the theme radius plus 2px. Inputs use the theme radius.
- **Icons.** Icons are 16px next to 14px text and 14px next to 12-13px text. An icon and its
  label always sit in a flex row with `align-items: center` and a 4-8px gap, never on a baseline.
- **Spacing.** Spacing follows a 4px grid. Stacked form fields are 20px apart. Card padding is
  24px. Sections are 40px apart.

## Overflow

- A shelf shows whole cards at rest. The column width is an exact fraction of the row: 4, 3, 2,
  or 1.15 columns depending on the shelf's own width, so a card is never cut at the edge. Phones
  show a deliberate peek of the next card. The arrows are hidden when the row fits and disabled
  at each end.
- Long single-line text (app names, summaries in rows, issue titles, file names) ends with an
  ellipsis and shows its full text on hover. Card summaries clamp at two lines.
- Tables scroll inside their card. Lower-priority columns hide at narrower widths rather than
  squeezing. Dates and file counts never wrap.
- Charts draw their lines in SVG and their labels in HTML. A stretched SVG would distort the text.
  The number of axis labels drops on narrow cards.
