# AI writing help

When an admin has connected the [AI assistant](/configure/ai), publishers get three helpers.
Each one fills in a field for you to review; nothing is saved until you save it.

## Draft a listing

On **Publish an app**, write the app name and a few notes in the description, then choose
**Draft with AI**. It writes:

- a one-sentence **summary** under 140 characters;
- a **description** of two to four short paragraphs: what it does, who it's for, and anything
  people need before installing.

On an existing app's **Manage** page, **Improve with AI** rewrites the listing using the
current text and the latest release notes.

## Release notes from changes

On **Manage → New release**, choose **Draft from changes** and paste what changed: commit
messages, a merged pull request list, a changelog fragment. The assistant turns it into short
release notes for the people installing the app, most noticeable changes first, and leaves out
internal refactoring.

## Alt text for screenshots

Under **Screenshots**, **Write alt text** describes a screenshot in one sentence for people
using screen readers. **Rewrite alt text** replaces an existing one. This needs a model that
accepts images (a *vision model* in the AI settings).

## Tips

- Give it facts: who uses the tool, what hardware it needs, what changed. It won't invent
  features, but it can only use what you give it.
- Keep your own voice: edit the draft before saving.
- Release notes are written for the people installing the app, not for developers. Keep
  developer details in your changelog.
