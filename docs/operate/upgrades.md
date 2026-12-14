# Upgrades

Kofra applies database changes automatically when it starts, so upgrading means installing the
newer version.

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
