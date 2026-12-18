# Staged rollouts and rollback

A staged rollout gives a new version to some people first, so a problem reaches a few of them
instead of everyone. When it looks good, you widen it, and when it doesn't, you roll back to the
version before it.

## Who gets a staged version

Choose **Some people first** under **Who gets it** when you upload a release, then pick either or both:

- **Share of people**: a percentage, from 0 to 100. Each person is placed by a fixed draw for that
  version, so the same people keep it as you widen it, and nobody who has it loses it.
- **Teams**: chosen [teams](/admin/teams) get it whatever the share. Use 0% with one or more teams to
  give it only to them, for example a QA team.

Everyone else keeps getting the version before it. The app's owner always gets the newest version.
Admins and anyone who can manage apps see every version on the Manage page, but get a staged version
like everyone else: add them to a team in the rollout if they should have it.

A staged version is "staged" everywhere the store hands out versions: the app page and its
download button, Kofra Desktop's update checks, the [VS Code extension gallery](/use/vscode-registry), and the
[pip, APT and RPM](/use/package-managers) indexes. People who aren't signed in only get versions
that are out to everyone.

A rollout starts once the version is live. If the release goes through review or a code scan
first, the share and teams you chose apply as soon as it's approved.

## Widen it or release it to everyone

In **Manage → Releases**, a staged version shows **Rolling out** with its share and teams. Choose
**Widen** to change the share or the teams, or **Release to everyone** to finish the rollout.

You can also narrow a rollout. People who already installed the version keep it, but they won't be
offered it again until it reaches them.

## Roll back

**Roll back to this** appears beside every earlier version that was released. Rolling back:

1. takes every newer live version out of use (its status becomes **Rolled back**, with your reason),
2. makes the version you chose the newest one again, for everyone.

People are offered the earlier version as an update the next time Kofra Desktop or the VS Code
extension checks. Files of a rolled-back version can't be downloaded, except by the people who look
after the app. Nothing is deleted, so **Release again** puts a rolled-back version back exactly as it
was rolled out before.

Every rollout change, rollback and release-again is recorded in the store's audit log, with who did
it and, for a rollback, the reason.

## From CI

The [GitHub Action](./ci#inputs) takes `rollout-percent` and `rollout-teams`, and the publish script
reads `KOFRA_ROLLOUT_PERCENT` and `KOFRA_ROLLOUT_TEAMS`:

```yaml
- uses: vineetjk/kofra/integrations/github-action@main
  with:
    server: https://apps.example.com
    token: ${{ secrets.KOFRA_TOKEN }}
    app: my-tool
    version: ${{ github.ref_name }}
    files: dist/*.msi
    rollout-percent: 10
    rollout-teams: QA
```

Then widen it from the Manage page, or with the API:

```bash
curl -X PUT -H "Authorization: Bearer $KOFRA_TOKEN" -H "Content-Type: application/json" \
  -d '{"percent": 50, "teams": ["QA"]}' \
  https://apps.example.com/api/v1/releases/<release id>/rollout
```

See [Releases in the API reference](/reference/api#releases) for rollback and release-again.
