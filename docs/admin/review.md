# Approvals and approval flows

Releases can wait for approval before people can install them. One reviewer is enough for a simple store. For more
control, **approval flows** send each kind of app through its own steps, for example Security and then IT for desktop
installers. Every decision is recorded.

## The store's review setting

Set it in **Admin → Settings → Access and review → Review before publishing**. It applies to every app type that
doesn't have an approval flow:

| Policy | What waits for approval |
| --- | --- |
| **A new app's first release** (default) | The first release of each app. Later releases from the same app go live straight away |
| **Every release** | Every release from publishers |
| **Never** | Nothing |

Releases held by this setting wait for the store's reviewers: admins, and anyone with a [role](./people#custom-roles)
that has **Review releases**. Admins' own releases are published immediately.

## Approval flows

**Admin → Approval flows** shows which app types go through which flow, and lists the flows. To start, pick one of the
ready-made flows (**Desktop software**, **Mobile apps**) and change it, or choose **New flow**.

| Setting | What it does |
| --- | --- |
| **App types** | The types that go through this flow. Each type belongs to at most one flow |
| **Use for every other type** | Makes this the default flow for types without their own flow, instead of the store's review setting. One flow can be the default |
| **Which releases** | The first release of each app, or every release |
| **Steps** | One to ten steps, in order. Each step needs approval before the next starts |
| **Questions for the publisher** | Details the publisher fills in when uploading, such as vendor, licence or business reason. Approvers see the answers next to the files |
| **Admins can decide any step** | Lets an admin approve or send back a step that isn't theirs, for example when an approver is away. It's recorded as an admin decision |
| **Admins' own releases go through this flow too** | Off by default: admins' releases are published immediately |

### Who approves a step

Each step is approved by one of:

- **Store reviewers**: admins and anyone whose role has **Review releases**.
- **A team**: anyone in the team, for example an IT team. See [Teams](./teams).
- **A role**: anyone with the role, for example an *IT approvers* role with no other responsibilities. See
  [Custom roles](./people#custom-roles).

A step can need more than one approval, from different people (up to 20). Nobody can approve their own release, and
each person approves a step only once.

### Questions for the publisher

Each question is short text, long text, a web address or a choice from a list, and can be required. Publishers answer
them on the app's **Manage** page when they upload a release. From CI or the API, send each answer as a form field named
`detail:<key>`, where `<key>` is the question's key shown by `GET /api/v1/approval-flows/preview?slug=<app>`. An upload
that misses a required answer is refused with the list of missing questions.

### Changing or deleting a flow

Changes apply to releases uploaded afterwards. A release already waiting keeps the steps and questions it started with.
Deleting a flow sends its app types back to the store's review setting. A role that a flow uses as approvers can't be
deleted until the flow uses other approvers.

## Approving

**Admin → Approvals** lists the releases waiting for you: the app, version, publisher, files with their SHA-256, the
publisher's answers, the flow's steps with the current one highlighted, and every decision so far. Reviewers and admins
also see the releases waiting on someone else.

- **Approve** records your approval for the current step. When the step has enough approvals it moves to the next; after
  the last step the release is published. You can add a comment.
- **Send back** rejects the release with a reason, at any step. The publisher sees it next to the version on their
  **Manage** page, fixes the problem and uploads a new version.

Team and role approvers see **Approvals** in their sidebar, with a count of releases waiting for them. They can download
the files of a release they're approving, even when the app is limited to other teams.

When [email](/configure/email) is set up, the approvers of each step are emailed when a release reaches it, and the
publisher is emailed when it's published or sent back.

## Network check

Kofra reads every uploaded file in the background and lists the internet addresses it may contact: the URLs, host
names and `address:port` pairs written in it, including text stored as UTF-16 the way Windows programs store it.
Zip-based packages (APK, VSIX, Python wheels, JAR, MSIX, NuGet) are opened, nested ones too, and each address shows
which file inside the package it came from. It also names the analytics and crash-reporting SDKs it recognises, such as
Sentry, Firebase, Application Insights, Mixpanel or Datadog, because they send data out.

Each file on the **Approvals** page shows:

| What you see | Meaning |
| --- | --- |
| **Not allowed** (amber) | An address that isn't on the store's allowed list. Ask the publisher what it's for |
| **Allowed** (green) | On the allowed list |
| Grey text with a reason | Usually nothing to worry about: XML schema names, licence links, certificate revocation checks that the operating system makes, placeholders, and addresses on your own network |
| **Partly checked** | Part of the file is compressed in a way Kofra can't open, such as the cabinets inside an MSI or an NSIS or Inno Setup installer. Addresses in those parts aren't listed; a sandbox run shows them |
| **Check failed** | Kofra couldn't read the file. It doesn't stop you approving |

The release can't be approved until the check has finished, which takes seconds for most files. Sending back doesn't
wait. When you approve a release whose files may contact addresses not on the allowed list, the approval dialog says so,
and the audit log records those addresses with your decision.

### The allowed list

Set it in **Admin → Settings → Access and review → Internet addresses apps may contact**, one per line: a domain
(`mycompany.com` also covers `login.mycompany.com`), an IPv4 address, or a range such as `10.0.0.0/8`. Admins can also
choose **Allow** next to an address on the **Approvals** page. The list applies to every app in the store, and changing it
updates every report straight away.

### What it can and can't tell you

The check lists addresses written in the file. It doesn't run the file, so it can't see an address the app builds at
run time, downloads later or receives from a server. Treat an empty list as "nothing obvious", not as proof. To stop
apps sending data out, block outgoing traffic at your firewall or proxy and allow only the addresses you trust; the
allowed list here is for reviewing, and blocks nothing by itself.

For more, run the file in a sandbox (below), and ask publishers which addresses their app contacts. The ready-made
**Desktop software** and **Mobile apps** flows include that question.

### Sandbox results

A sandbox installs and runs the file in an isolated machine and records every connection it makes. Its results appear
next to Kofra's own check, marked **Sandbox run**. An address a sandbox saw is only treated as usual when it's on your
own network: a schema or certificate host that a program actually contacted is flagged like any other.

For **CAPE**, Kofra ships a ready-made bridge: one Python script that runs on the CAPE server, submits each waiting
file and reports what it contacted. Its guide covers the whole setup, from the isolated network to the systemd service:
[integrations/cape-bridge](https://github.com/vineetjk/kofra/tree/main/integrations/cape-bridge).

Connect any other sandbox (a script driving a test VM, your security team's service) through the API:

1. An admin creates a token on their **Account** page with **Sandbox: report what files contact**. A sandbox token can
   only list waiting files, download them and report on them. It can't browse the store or publish.
2. The sandbox polls `GET /api/v1/network-checks/queue` for files of releases waiting for approval that it hasn't
   reported on, downloads each one, and runs it.
3. It sends what it saw with `PUT /api/v1/artifacts/<id>/network-report`:

```bash
curl -X PUT "$KOFRA/api/v1/artifacts/$FILE_ID/network-report" \
  -H "Authorization: Bearer $SANDBOX_TOKEN" -H "Content-Type: application/json" \
  -d '{ "tool": "CAPE 2.4", "connections": [
        { "host": "api.vendor.com", "ip": "203.0.113.5", "port": 443, "protocol": "tcp" },
        { "ip": "198.51.100.23", "port": 9443, "protocol": "udp" } ] }'
```

An admin signed in can send the same request, to record what they saw when they tried the app on a test machine. A
new report for the same file replaces the last one.

## Approval history

On the app's **Manage** page, **Approvals** next to a release shows its flow, where it is, the publisher's answers and
who approved or sent it back at each step, when, and with what comment. Every decision is also in the audit log
(`release.approve`, `release.reject`).

## What to check

- The files are what the publisher says they are, for the platforms shown.
- The version, notes and answers make sense.
- For a new app: the listing is clear and in the right category.
- Every address marked **Not allowed** has a reason you accept, and matches what the publisher said it contacts.

Download a file and compare its SHA-256 with the one shown before running it.

## Withdrawing a release

If a published release turns out to be bad, an admin, or anyone whose role has **Withdraw releases**, can
**Withdraw** it from the app's **Manage** page. It disappears from the store, and the previous release becomes the latest
again. Its version number stays used.
