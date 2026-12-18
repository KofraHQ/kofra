# Overview and AI insights

**Console → Overview** shows how the store is used.

![The console overview with install figures](../images/admin-overview.png){.shot}

## Figures

| Figure | Meaning |
| --- | --- |
| Installs, 30 days | Downloads in the last 30 days, and all time |
| Apps | Apps in the store, and how many releases are live |
| People | Active accounts |
| Waiting for review | Releases in the review queue |

Below them, under **Installs**: **installs over time**, **installs by platform** (from the
visitor's device), and the **most installed apps**. Choose **30 days** or **90 days** (one bar a
day) or **1 year** (one bar a week). The figures above the chart stay at 30 days.

**Export CSV** downloads the chosen range with one row per day, app, version and platform:
`date,app,name,version,platform,installs,people`. *People* counts installs by signed-in accounts,
once each. Spreadsheet programs won't run anything in the file: a cell that starts with `=`, `+`,
`-` or `@` is written with a `'` in front.

Each app's own installs, per version, are on its [Insights page](/telemetry/console#installs).

## AI insights

With the [AI assistant](/configure/ai) connected, **Analyse the store** sends the store's
figures for the last 30 days to the model and shows three to six findings, each with a
suggested action. For example: which apps are growing, which crash a lot, which have poor
reviews, which listings need screenshots or a description, and which platforms lack builds.

The findings are generated each time you ask and aren't stored. Check them against the data
before acting; the model can be wrong. [What's sent](/configure/ai#security-and-privacy) is
aggregate figures and the text of a few low-rated reviews, never names or emails.
