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

## Approval history

On the app's **Manage** page, **Approvals** next to a release shows its flow, where it is, the publisher's answers and
who approved or sent it back at each step, when, and with what comment. Every decision is also in the audit log
(`release.approve`, `release.reject`).

## What to check

- The files are what the publisher says they are, for the platforms shown.
- The version, notes and answers make sense.
- For a new app: the listing is clear and in the right category.

Download a file and compare its SHA-256 with the one shown before running it.

## Withdrawing a release

If a published release turns out to be bad, an admin, or anyone whose role has **Withdraw releases**, can
**Withdraw** it from the app's **Manage** page. It disappears from the store, and the previous release becomes the latest
again. Its version number stays used.
