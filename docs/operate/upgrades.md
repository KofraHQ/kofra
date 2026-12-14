# Upgrades

Kofra applies database changes automatically when it starts, so upgrading means installing the
newer version.

## Update from the store

When a newer release is published on GitHub, store admins see a strip across the top of every
page: **Kofra 0.2.0 is available**. **Update now** downloads the release, checks it against the
release's `SHA256SUMS`, saves a copy of the built-in database, installs it and restarts the store
(about a minute). The strip follows the progress and the page reloads on the new version. Settings,
uploaded files and the database are kept.

| Install | Update now |
| --- | --- |
| `.deb` | Works. A small root service, `kofra-updater`, does the install; the store itself never runs as root |
| `.msi` | Works. A one-off Windows task installs the new MSI |
| Docker | The strip tells you to pull the new image; a container can't replace itself |
| Source | The strip links to the release |

Only the server contacts `github.com` and `api.github.com`, never visitors' browsers. Set
`KOFRA_UPDATE_CHECK=false` to turn the check off, or `KOFRA_UPDATE_REPO=owner/name` to follow a
fork. Stores installed before this feature existed need one manual upgrade (below) to get it.
With an external PostgreSQL server, back up the database yourself first; Kofra only copies its
built-in one.

## Manual upgrade

| Install | Upgrade |
| --- | --- |
| `.deb` | `sudo apt install ./kofra_<new>_amd64.deb`. The service restarts by itself. The built-in database is copied to `/var/lib/kofra/backups/` first; the five most recent copies are kept |
| `.msi` | Run the newer MSI. It replaces the previous version and restarts the service. `C:\ProgramData\Kofra` is untouched |
| Docker | `docker pull ghcr.io/vineetjk/kofra:<new>` and recreate the container. The volume keeps your data |
| Source | `git pull && npm ci && npm run build`, then restart |

- Settings files are never overwritten by upgrades.
- Downgrading is not supported. To go back, restore a backup taken before the upgrade.
- To apply migrations without starting the server, for example before switching traffic, run
  `kofra migrate`.

Release notes for each version are on the
[Releases page](https://github.com/vineetjk/kofra/releases).
