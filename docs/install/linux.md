# Ubuntu and Debian (.deb)

## Install

Download `kofra_<version>_amd64.deb` (or `_arm64.deb` for ARM servers) from the
[Releases page](https://github.com/vineetjk/kofra/releases) and install it:

```bash
sudo apt install ./kofra_0.1.0_amd64.deb
```

The installer:

- creates a `kofra` system user;
- installs Kofra to `/opt/kofra` and the `kofra` command to `/usr/bin`;
- writes the settings file `/etc/kofra/kofra.env` with a one-time setup token;
- stores data in `/var/lib/kofra`;
- starts the `kofra` systemd service on port 8080 and prints the setup link.

Open the setup link to [set up the store](./setup). If you missed it, the link is also in
`/var/lib/kofra/setup-link.txt` until setup is done.

## Managing the service

```bash
systemctl status kofra        # is it running?
journalctl -u kofra -f        # follow the logs
sudo systemctl restart kofra  # after changing /etc/kofra/kofra.env
```

The service runs as the unprivileged `kofra` user with a hardened systemd profile: a
read-only system, a private `/tmp`, and write access only to `/var/lib/kofra`.

## Firewall

Allow the port if your server has a firewall:

```bash
sudo ufw allow 8080/tcp
```

When Kofra sits behind a reverse proxy on the same machine, keep 8080 closed to the outside and
set `KOFRA_HOST=127.0.0.1`. See [HTTPS and reverse proxies](/configure/https).

## Files and folders

| Path | Contents |
| --- | --- |
| `/opt/kofra` | Program files and the bundled Node.js |
| `/etc/kofra/kofra.env` | [Settings](/configure/settings). Kept on upgrade and on `apt remove` |
| `/var/lib/kofra/db` | Built-in database |
| `/var/lib/kofra/files` | Uploaded installers, screenshots and icons, stored by SHA-256 |
| `/var/lib/kofra/secret.key` | Key that encrypts stored secrets such as the AI API key |
| `/var/lib/kofra/backups` | Database copies taken before each upgrade |

## Upgrade and uninstall

See [Upgrades](/operate/upgrades). To remove Kofra: `sudo apt remove kofra` keeps the data and
settings; `sudo apt purge kofra` removes them too.
