# Installing and running Kofra

Kofra is one server process. It keeps its data in a built-in PostgreSQL database (embedded in
the process) and a folder of uploaded files, so a single machine is enough. For larger stores
you can point it at an external PostgreSQL server instead.

- [Requirements](#requirements)
- [Ubuntu and Debian (.deb)](#ubuntu-and-debian-deb)
- [Windows (.msi)](#windows-msi)
- [Docker](#docker)
- [From source](#from-source)
- [First-run setup](#first-run-setup)
- [Configuration reference](#configuration-reference)
- [LDAP and Active Directory](#ldap-and-active-directory)
- [HTTPS and reverse proxies](#https-and-reverse-proxies)
- [Upgrading](#upgrading)
- [Backups and restore](#backups-and-restore)
- [Command line](#command-line)
- [Uninstalling](#uninstalling)
- [Troubleshooting](#troubleshooting)

## Requirements

| | Minimum | Recommended |
| --- | --- | --- |
| CPU | 1 core | 2 cores |
| Memory | 1 GB | 2 GB |
| Disk | 2 GB plus the size of your installers | SSD |
| OS | Ubuntu 20.04+, Debian 11+, Windows Server 2019+ / Windows 10+, or any Docker host | |

The installers include their own Node.js runtime; nothing else needs to be installed.

## Ubuntu and Debian (.deb)

Download `kofra_<version>_amd64.deb` (or `_arm64.deb`) from the
[Releases page](https://github.com/vineetjk/kofra/releases) and install it:

```bash
sudo apt install ./kofra_0.2.0_amd64.deb
```

The installer:

- creates a `kofra` system user,
- installs Kofra to `/opt/kofra` and the `kofra` command to `/usr/bin`,
- writes the settings file `/etc/kofra/kofra.env` with a one-time setup token,
- stores data in `/var/lib/kofra`,
- starts the `kofra` systemd service on port 8080 and prints the setup link.

```bash
systemctl status kofra        # is it running?
journalctl -u kofra -f        # logs
sudo systemctl restart kofra  # after changing /etc/kofra/kofra.env
```

The service runs as the unprivileged `kofra` user with a hardened systemd profile (read-only
system, private `/tmp`, writes only to `/var/lib/kofra`).

**Firewall:** allow the port if needed, for example `sudo ufw allow 8080/tcp`.

## Windows (.msi)

Download `kofra-<version>-x64.msi` from the Releases page and run it as an administrator, or
install silently:

```powershell
msiexec /i kofra-0.2.0-x64.msi /qn
```

The installer:

- installs Kofra to `C:\Program Files\Kofra` (with its own Node.js runtime),
- registers and starts the **Kofra** Windows service (automatic start, restarts on failure),
- opens TCP port 8080 in Windows Firewall,
- creates `C:\ProgramData\Kofra\kofra.env` (settings), `C:\ProgramData\Kofra\data` (database
  and files) and `C:\ProgramData\Kofra\logs`,
- adds **Kofra** to the Start menu (open the store, open settings, open the data folder).

The first-run setup link is in **`C:\ProgramData\Kofra\data\setup-link.txt`** (also in the
service log). The file is deleted once setup is complete.

```powershell
Get-Service Kofra
Restart-Service Kofra           # after editing kofra.env
Get-Content C:\ProgramData\Kofra\logs\kofra-service.out.log -Tail 50
```

The service runs as LocalSystem. To run it as a less privileged account, change the account
in **Services → Kofra → Log On** and give that account Modify rights on
`C:\ProgramData\Kofra`.

If you change `KOFRA_PORT`, update the firewall rule named "Kofra app store" to match.

## Docker

```bash
docker run -d --name kofra -p 8080:8080 -v kofra-data:/var/lib/kofra \
  --restart unless-stopped ghcr.io/vineetjk/kofra:latest
docker logs kofra    # shows the setup link
```

Any setting below can be passed with `-e`, for example `-e KOFRA_PUBLIC_URL=https://apps.example.com`.

With Docker Compose (optionally with a separate PostgreSQL container):

```bash
cp deploy/compose/.env.example deploy/compose/.env
docker compose -f deploy/compose/docker-compose.yml up -d
docker compose -f deploy/compose/docker-compose.yml --profile postgres up -d   # with PostgreSQL
```

## From source

```bash
git clone https://github.com/vineetjk/kofra && cd kofra
npm ci && npm run build
KOFRA_DATA_DIR=/srv/kofra node dist/kofra/server.mjs serve
```

`dist/kofra` is self-contained (it only needs Node.js 22+) and can be copied to another
machine.

## First-run setup

Open the setup link. It contains a one-time token so only the person who installed Kofra can
claim the store. The wizard asks for:

1. **Store** — name, description and short name.
2. **Appearance** — brand colour (with a live preview and a readability check), light/dark,
   corner style.
3. **Admin account** — your name, email and password (at least 12 characters).

You're signed in straight away. Everything can be changed later under **Admin → Settings**.

## Configuration reference

Settings are environment variables. The packages read them from a settings file
(`/etc/kofra/kofra.env` on Linux, `C:\ProgramData\Kofra\kofra.env` on Windows) whose path is
given by `KOFRA_CONFIG`. Environment variables override the file. Restart Kofra after changes.

| Setting | Default | Meaning |
| --- | --- | --- |
| `KOFRA_HOST` | `0.0.0.0` | Address to listen on |
| `KOFRA_PORT` | `8080` | Port to listen on |
| `KOFRA_PUBLIC_URL` | — | Address people use, e.g. `https://apps.example.com`. Needed behind a proxy; enables secure cookies over HTTPS |
| `KOFRA_DATA_DIR` | `./.kofra-data` | Built-in database (`db/`) and uploads (`files/`) |
| `KOFRA_FILES_DIR` | `$KOFRA_DATA_DIR/files` | Put uploads somewhere else, e.g. a larger disk |
| `DATABASE_URL` | — | `postgres://user:password@host:5432/db` to use an external PostgreSQL 13+ instead of the built-in database |
| `KOFRA_SETUP_TOKEN` | random | Token for first-run setup |
| `KOFRA_SESSION_DAYS` | `14` | How long people stay signed in |
| `KOFRA_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `KOFRA_DEMO` | `false` | Fill an empty store with sample apps (for trying Kofra out) |
| `KOFRA_LDAP_*` | — | Directory sign-in; see below |

Store policies are set in the web UI (**Admin → Settings**): whether people must sign in to
browse, when releases need review (a new app's first release, every release, or never), and
the largest file publishers may upload.

### Roles

| Role | Can |
| --- | --- |
| Member | Browse, download, rate, review and like apps |
| Publisher | Everything a member can, plus create apps, upload releases and screenshots, and use API tokens |
| Admin | Everything, plus review releases, manage people and change settings. Admins' own releases skip review |

## LDAP and Active Directory

Kofra signs people in against your directory with the standard search-then-bind method: it
connects with a service account, finds the user, then checks their password by binding as
them. Accounts are created in Kofra the first time someone signs in.

**Active Directory example**

```ini
KOFRA_LDAP_URL=ldaps://dc01.example.com:636
KOFRA_LDAP_BIND_DN=CN=svc-kofra,OU=Service Accounts,DC=example,DC=com
KOFRA_LDAP_BIND_PASSWORD=...
KOFRA_LDAP_BASE_DN=DC=example,DC=com
KOFRA_LDAP_USER_FILTER=(|(sAMAccountName={{username}})(userPrincipalName={{username}})(mail={{username}}))
KOFRA_LDAP_ADMIN_GROUP=CN=Kofra Admins,OU=Groups,DC=example,DC=com
KOFRA_LDAP_PUBLISHER_GROUP=CN=Kofra Publishers,OU=Groups,DC=example,DC=com
KOFRA_LDAP_LABEL=Example account
```

**OpenLDAP example**

```ini
KOFRA_LDAP_URL=ldap://ldap.example.com:389
KOFRA_LDAP_BIND_DN=cn=kofra,dc=example,dc=com
KOFRA_LDAP_BIND_PASSWORD=...
KOFRA_LDAP_BASE_DN=ou=people,dc=example,dc=com
KOFRA_LDAP_USER_FILTER=(|(uid={{username}})(mail={{username}}))
KOFRA_LDAP_ADMIN_GROUP=cn=kofra-admins,ou=groups,dc=example,dc=com
KOFRA_LDAP_PUBLISHER_GROUP=cn=kofra-publishers,ou=groups,dc=example,dc=com
```

| Setting | Default | Meaning |
| --- | --- | --- |
| `KOFRA_LDAP_URL` | — | `ldaps://host:636` (recommended) or `ldap://host:389`. Setting it turns LDAP on |
| `KOFRA_LDAP_BIND_DN` / `_PASSWORD` | — | Service account used to look people up (leave empty for anonymous search) |
| `KOFRA_LDAP_BASE_DN` | — | Where to search for people |
| `KOFRA_LDAP_USER_FILTER` | `(|(uid={{username}})(sAMAccountName={{username}})(mail={{username}}))` | `{{username}}` is what the person types, safely escaped |
| `KOFRA_LDAP_EMAIL_ATTRIBUTE` | `mail` | Attribute holding the email address |
| `KOFRA_LDAP_NAME_ATTRIBUTE` | `displayName` | Attribute holding the display name |
| `KOFRA_LDAP_ADMIN_GROUP` | — | Members become Kofra admins |
| `KOFRA_LDAP_PUBLISHER_GROUP` | — | Members become publishers |
| `KOFRA_LDAP_LABEL` | `Company account` | Wording on the sign-in page |
| `KOFRA_LDAP_TLS_VERIFY` | `true` | Set `false` only for testing with self-signed certificates |

**Groups and roles.** Group membership is read from `memberOf` (Active Directory, OpenLDAP
with the memberof overlay) or, failing that, by checking the group entry's `member`,
`uniqueMember` or `memberUid`. When either group setting is used, roles follow the directory
at every sign-in. When neither is set, directory users start as members and admins set roles
on the **People** page.

**Local accounts keep working.** The admin created during setup, and anyone added on the People
page, signs in with their Kofra password even when LDAP is on. Use this as a break-glass
account if the directory is unreachable.

## HTTPS and reverse proxies

Run Kofra behind your usual reverse proxy and set `KOFRA_PUBLIC_URL` to the public HTTPS
address. Allow large request bodies for uploads.

**nginx**

```nginx
server {
  listen 443 ssl http2;
  server_name apps.example.com;
  ssl_certificate     /etc/ssl/apps.example.com.crt;
  ssl_certificate_key /etc/ssl/apps.example.com.key;
  client_max_body_size 4g;
  proxy_request_buffering off;

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }
}
```

**Caddy**

```
apps.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

On Windows, IIS with Application Request Routing works the same way; set
`maxAllowedContentLength` high enough for your installers.

## Upgrading

Kofra applies database changes automatically when it starts, so upgrading is installing the
newer package.

| Install | Upgrade |
| --- | --- |
| .deb | `sudo apt install ./kofra_<new>_amd64.deb` — the service restarts by itself. The built-in database is copied to `/var/lib/kofra/backups/` first (the five most recent copies are kept) |
| .msi | Run the newer MSI. It replaces the previous version and restarts the service; `C:\ProgramData\Kofra` is untouched |
| Docker | `docker pull ghcr.io/vineetjk/kofra:latest` and recreate the container (the volume keeps your data) |
| Source | `git pull && npm ci && npm run build`, then restart |

Settings files are never overwritten by upgrades. Downgrading is not supported; restore a
backup instead.

To apply migrations without starting the server (for example before switching traffic), run
`kofra migrate`.

## Backups and restore

Everything lives in the data folder (`/var/lib/kofra`, `C:\ProgramData\Kofra\data`, or the
Docker volume) plus the settings file.

**Built-in database:** stop Kofra, copy the data folder, start Kofra.

```bash
sudo systemctl stop kofra
sudo tar -czf kofra-backup-$(date +%F).tgz -C /var/lib kofra /etc/kofra
sudo systemctl start kofra
```

To restore, stop Kofra, put the folder back (owned by `kofra:kofra` on Linux) and start it.

**External PostgreSQL:** back up the database with `pg_dump` and the `files` folder with your
usual file backup.

## Command line

On Linux the package installs `kofra`; on Windows run
`"C:\Program Files\Kofra\node\node.exe" "C:\Program Files\Kofra\server.mjs" <command>` with
`KOFRA_CONFIG` set to the settings file.

| Command | What it does |
| --- | --- |
| `kofra serve` | Run the server (what the service does) |
| `kofra migrate` | Apply database migrations and exit |
| `kofra reset-password <email>` | Give a local account a new random password and sign it out everywhere |
| `kofra version` | Print the version |

## Uninstalling

| Install | Remove the app | Also remove data |
| --- | --- | --- |
| .deb | `sudo apt remove kofra` | `sudo apt purge kofra` |
| .msi | Settings → Apps → Kofra → Uninstall | Delete `C:\ProgramData\Kofra` |
| Docker | `docker rm -f kofra` | `docker volume rm kofra-data` |

## Troubleshooting

| Problem | What to check |
| --- | --- |
| The setup link says the token is wrong | Use the newest link: `/etc/kofra/kofra.env` (`KOFRA_SETUP_TOKEN`) on Linux, `setup-link.txt` on Windows, or the log |
| "Cross-site request blocked" when saving | Kofra checks that changes come from its own address. Behind a proxy, forward the `Host` (or `X-Forwarded-Host`) header and set `KOFRA_PUBLIC_URL` |
| Signed out right after signing in over HTTPS | Set `KOFRA_PUBLIC_URL` to the `https://` address |
| LDAP users can't sign in | Check the log for "LDAP sign-in failed". Test the service account and filter with `ldapsearch`. For `ldaps://` with an internal CA, add the CA to the system trust store (or `NODE_EXTRA_CA_CERTS=/path/ca.pem`) |
| Uploads fail at around 1 MB or 100 MB | Raise the proxy's body size limit (`client_max_body_size` in nginx) |
| A download button says "See downloads" | No file in the latest release matches the visitor's device; check the platform shown for each file on the app's **Manage** page |
| Forgot the admin password | `sudo kofra reset-password admin@example.com` |
