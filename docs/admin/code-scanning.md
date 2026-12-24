# Source code and code scanning

Kofra can ask publishers for the source code of each release, keep an exact copy of it with that version, and scan it
with Fortify before anyone reviews the release. A release that fails the scan goes back to its publisher with the
report. They fix the code and send it again without filling in the release form a second time.

Everything here is set in **Console → Code scanning**. Only admins see that page.

## How a release moves

1. The publisher fills in the release form and picks the source code: a GitLab project at a branch, tag or commit, an
   SVN path at a revision, or a zip file.
2. Kofra fetches the code at that exact commit or revision and saves a snapshot with the release. The release shows
   **Being scanned**.
3. The scanner checks the snapshot and Kofra applies the store's **pass rule**.
   - **Passed:** the release goes to review, or straight to the store when nothing needs review. Reviewers see the
     scan summary, the source code and the report next to the files.
   - **Needs fixes:** the publisher gets an email and sees the report on the app's page, with each issue by file and
     line and advice on how to fix it. **Send fixed code** takes a new commit, revision or zip and starts the next scan.
   - **Couldn't scan:** something went wrong outside the code, such as Fortify being unreachable. Admins and the
     publisher can choose **Scan again**.

Releases sent without source code skip the scan, unless **Ask for the source code with every release** is on.

## Source code

| Setting | What it does |
| --- | --- |
| **Ask for the source code with every release** | Publishers can't send a release without code. When it's off, code is optional |
| **Let publishers upload a zip** | For apps that aren't in GitLab or SVN. The upload limit is the store's file size limit |

Tokens, secrets and passwords are stored encrypted with the server's key. They're never shown again: leave a field empty
to keep what's saved.

### GitLab

Works with GitLab.com and self-managed GitLab.

**Sign in with GitLab (recommended).** Each publisher signs in with their own GitLab account and picks from the projects
they can already see, so nobody has to add Kofra to a project.

1. In GitLab, open **Admin area → Applications** (or a group's **Settings → Applications**) and add an application.
2. Give it the scope `read_api` and paste the **redirect URI** shown on the Code scanning page. It's
   `<public URL>/api/v1/scm/gitlab/callback`.
3. Keep **Confidential** on, then copy the **Application ID** and **Secret** into Kofra.

Kofra uses the authorization code flow with PKCE. It asks for `read_api` only, which lets it read code and nothing else.
A publisher can disconnect at any time from the source picker.

**Service account (fallback).** A read-only access token (scope `read_api`) for a GitLab user or bot that teams add to
their projects as a Reporter. It's used when a publisher hasn't signed in, and for releases sent from CI.

### SVN

Kofra runs the `svn` command line client, which must be installed on the server. Set `KOFRA_SVN_COMMAND` if it's not on
the `PATH`.

| Setting | What it does |
| --- | --- |
| **Repository root** | For example `https://svn.example.com/repos/firmware`. Publishers type a path under it |
| **Service account** | A read-only SVN user that can read the repositories teams publish from |
| **Let publishers use their own SVN login** | Each publisher can save their own login. Kofra checks it against SVN, then stores it encrypted for that person only |

Kofra exports the path at the revision the publisher picks, or the newest one, and records the revision number.

## The scanner

Turn on **Scan before review** and choose one of four scanners.

### Fortify SSC with ScanCentral SAST (on-premises)

Kofra unpacks the snapshot and runs the **ScanCentral SAST client** on the Kofra server, which packages the code and
sends it to your ScanCentral controller. When the scan finishes, Kofra reads the issues from the SSC API.

Before you start:

- Install the ScanCentral SAST client on the Kofra server. If `scancentral` isn't on the server's `PATH`, set
  `KOFRA_SCANCENTRAL_CLIENT` to its full path. It's a server setting, so nobody can change which program Kofra runs
  from the web console.
- Create a **CIToken** in SSC for a user that can create application versions and upload results.
- Optional: the **ScanCentral controller** address. Without it, the client finds the controller through SSC.

Kofra starts each scan with `-bt none`, so the code is scanned as it is, without a build. Languages that Fortify needs
to build first, such as Java with Maven or .NET, may need a different build setting. Talk to your Fortify admin before
relying on those results.

### Fortify on Demand

Kofra uploads the snapshot to Fortify on Demand's API and polls until the static scan is done.

- **API key and secret:** an API key with permission to start scans and read issues.
- **API address and portal address:** for example `https://api.ams.fortify.com` and `https://ams.fortify.com`.
- **Settings for applications Kofra creates:** the owner, assessment type, entitlement, technology stack and language
  level IDs. Find them in the portal or ask your Fortify admin.

### Fortify on this server (sourceanalyzer)

Kofra runs Fortify's own analyzer, `sourceanalyzer`, on the Kofra server and reads its results file. You don't need SSC,
ScanCentral or Fortify on Demand, and the code never leaves the server.

Before you start:

- Install **Fortify Static Code Analyzer** (now called OpenText SAST) on the Kofra server, with its license and
  Rulepacks. The user Kofra runs as must be able to run it. The Kofra Docker image doesn't include it.
- If `sourceanalyzer` isn't on the server's `PATH`, set `KOFRA_SOURCEANALYZER` to its full path, for example
  `/opt/fortify/bin/sourceanalyzer`. It's a server setting, so nobody can change which program Kofra runs from the web
  console.
- For counts that match Fortify's own reports, Kofra runs Fortify's `FPRUtility` from the same folder as
  `sourceanalyzer`. Set `KOFRA_FPRUTILITY` if it's somewhere else. Without it, Kofra counts from the results file.
- For a PDF report with each scan, set `KOFRA_BIRT_REPORT_GENERATOR` to Fortify's `BIRTReportGenerator`. It comes with
  OpenText Application Security Tools, for example
  `/opt/fortify/OpenText_Application_Security_Tools_26.4.0/bin/BIRTReportGenerator`.
- Check the server's memory. Fortify scans can need many gigabytes, on top of what Kofra uses.
- With several Kofra servers on one database, install it on all of them. Any of them can pick up a scan.

| Setting | What it does |
| --- | --- |
| **Memory limit** | The most memory a scan may use, in GB (`-Xmx`). Empty lets Fortify decide from the server's memory |
| **Time limit** | A scan that takes longer is stopped. The default is 240 minutes |
| **PDF report** | Which Fortify report to make: Developer Workbook, OWASP Top 10, CWE Top 25 or PCI DSS Compliance. Needs `KOFRA_BIRT_REPORT_GENERATOR` |
| **Accept scans that leave out code that needs a build** | See below. Off by default |

Each server runs one scan at a time; other releases wait as **Waiting to scan**. If the server restarts during a scan,
the scan starts again.

Kofra scans a clean copy of the source code, without version control folders (`.git`, `.svn`) or dependency folders
(`node_modules`). With those present, Fortify can quietly read only part of a project. Fortify's hints, its guesses about
frameworks from file names, are turned off, so the same code always scans the same way.

**What reviewers get.** Besides the issues, the scan report has:

- **Code files not scanned:** every code file Fortify didn't read, by language, such as Rust, shell scripts and
  PowerShell, which Fortify doesn't read. Nothing in them was checked, so they're listed, never counted as clean. The
  review queue shows how many there are.
- **PDF report** and **Fortify results** downloads. The results file (FPR) opens in Fortify Audit Workbench. Kofra
  scans without bundling the source into it, so the PDF and Audit Workbench may not show code snippets.

**Code that needs a build.** Kofra never builds publishers' code, so their build scripts don't run on your server.
Fortify can't read C and C++ without a build, and it may leave out other compiled languages. It still reports success,
so a release could pass without that code being looked at. Kofra compares the files Fortify read with the source code,
and when compiled code is missing the release shows **Couldn't scan** with the names of some of the files. If you
accept these scans, the release is judged on the rest, and publishers and reviewers see what was left out.

**Severities** are Fortify Priority Order, worked out from each rule's impact, accuracy and probability and the issue's
confidence. SSC and Audit Workbench use the same order, but their filters and audits can hide or change issues, so
counts can differ.

### Test scanner

A built-in checker for trying the flow. It looks for a few obvious problems, such as passwords written in the code,
`eval`, string-built SQL, MD5 and plain `http://` links. **It isn't Fortify and isn't a security scan.**

### Fortify applications and versions

By default, Kofra creates a Fortify application for each Kofra app and a version (SSC) or release (Fortify on Demand)
named from the templates: `{app}` is the app's name, `{slug}` its short name and `{version}` the release's version. Turn
off **Create it in Fortify when it doesn't exist** to only use entries that exist already.

Scans with Fortify on this server have no applications or versions, so this part doesn't apply to them.

Under **Fortify entries for apps**, map a Kofra app to an existing Fortify application and version instead.

### The pass rule

For each severity (Critical, High, Medium, Low), choose **None allowed**, **Up to** a number, or **Any number**. The
default allows no Critical and no High issues. A release goes to review only when its scan stays within every limit.

### Save and test

**Save and test** saves the settings, then checks the address and credentials without starting a scan. It doesn't
check that the ScanCentral client runs or that your Fortify on Demand IDs are right. For Fortify on this server, it runs
`sourceanalyzer -version`, which doesn't check the license. GitLab's **Save and test** works
the same way.

Kofra calls internal hosts such as an on-premises GitLab or SSC. It refuses cloud metadata and link-local addresses
(such as `169.254.169.254`), and addresses with a user name or password in them.

## What publishers and reviewers see

- **Publishers** pick the source on the release form, see each release's scan state in **Releases**, and open the
  report with **Fix**. The report groups issues by file and line, gives advice for each one, links to Fortify's own
  report where there is one, and can be downloaded as CSV.
- **Reviewers** see a scan summary on each release in the review queue: who scanned it, the counts, the rule, the source
  and its commit or revision. They can download the source code and open the report.

Only admins, reviewers and the app's own publishers can download a release's source code.

## False alarms

A scanner reports what looks like a problem, and some of what it reports isn't one. Instead of loosening the pass rule
for every app, a reviewer or admin can mark a single finding as a **false alarm**:

1. Open the release's scan report: from the review queue, where **Stopped by the code scan** lists the releases the scan
   held back, or from the app's releases.
2. Choose **Mark as a false alarm** under the finding and say why it isn't a real problem. A reason is required.

What a mark does:

- The finding stays in the report, crossed out with the reason, but it doesn't count towards the pass rule. A release
  held back only by findings marked this way goes on to review straight away.
- The mark belongs to the app, so later scans of the same app keep it, even when the finding's line moves.
- When the code around the finding changes, the mark stops applying and the finding counts again until someone looks at
  it. The report says so. Blank lines and spacing don't count as a change.
- Nobody can mark findings in an app they own or a release they sent, admins included.
- **Undo** takes a mark back. A release still held by the scan stays held; one already in review stays in review, and
  its report counts the finding again.
- Marking and undoing are in the audit log, with who, when and the reason, and the CSV report has the reason too.

New findings still count. A release with a new Critical finding is held back however many old ones are marked.

With SSC you can also suppress a finding in SSC itself: Kofra leaves out findings that are suppressed, hidden or removed
there.

## What hasn't been tried against real servers yet

The GitLab and Fortify parts are built from the published APIs and tested against stand-ins, not real servers. Try them
on a test project before you turn on **Ask for the source code with every release**.

| Part | How it was tested |
| --- | --- |
| GitLab sign-in, projects, branches and archive download | Against a stand-in GitLab API |
| SVN export, revisions and logins | Against a real SVN server |
| Fortify SSC and ScanCentral | Against a stand-in SSC API and a stand-in `scancentral` command |
| Fortify on Demand | Against a stand-in Fortify on Demand API |
| Fortify on this server | Reading results: against results files from real Fortify scans. Running scans, counts and PDF reports: against stand-in `sourceanalyzer`, `FPRUtility` and `BIRTReportGenerator` commands, not licensed ones |
| Test scanner | Fully |
