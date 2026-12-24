# Settings reference

Kofra has two kinds of settings:

- **Server settings**: environment variables, usually kept in a settings file. They need a
  restart.
- **Store settings**: name, branding and policies, changed in the web UI under
  **Admin → Settings**. They apply immediately. See
  [Store settings and branding](/admin/settings).

## The settings console

You don't have to edit files. The **settings console** shows the important server settings on one screen: the public address, port and log level, the database (built-in or your own PostgreSQL), file storage (disk or an S3 bucket), single sign-on and directory sign-in. Each section has a **Test** button that checks the values you typed before you save them: it connects to the database, reads the bucket, fetches the provider's configuration or signs in to the directory. Email lives in **Admin → Settings → Email**, because it is stored with the store.

- **First run:** on the setup page, choose **Review server settings first**, or open `/setup/server?token=<setup token>`. Only the setup token opens it, and only until the store exists.
- **Afterwards:** **Admin → Server**, for admins.

Changes are saved to a file in the data folder and **take effect after a restart**. The console tells you which settings are waiting. **Restart now** is offered when Kofra runs under a service that starts it again (the `.deb` and `.msi` packages, or Docker with a restart policy). On other installs it shows the command to run.

Secrets (the database password, S3 secret key, single sign-on client secret, directory password) are never sent back to the browser. A saved secret shows as saved; leave the field empty to keep it.

### Where each value comes from

From strongest to weakest:

1. **Environment variables** set where the server starts. The console shows these as locked and can't change them.
2. **Saved in the console**: `console.env` in the data folder. This is the one file the server is allowed to write, so it works with the hardened `.deb` service.
3. **The settings file** (`kofra.env`), which stays read-only.
4. The default.

Each field shows its source. **Remove my change** deletes the console's value, so the lower layer applies again.

## The settings file

The packages read `KOFRA_CONFIG`, which points to a file of `KEY=value` lines:

| Install | File |
| --- | --- |
| `.deb` | `/etc/kofra/kofra.env` |
| `.msi` | `C:\ProgramData\Kofra\kofra.env` |
| Docker | Pass variables with `-e`, or `--env-file` |

```ini
# /etc/kofra/kofra.env
KOFRA_PORT=8080
KOFRA_PUBLIC_URL=https://apps.example.com
KOFRA_LOG_LEVEL=info
```

Lines starting with `#` are comments. Values may be quoted. Real environment variables
override the file. Restart Kofra after a change.

## Server

| Setting | Default | Meaning |
| --- | --- | --- |
| `KOFRA_HOST` | `0.0.0.0` | Address to listen on. Use `127.0.0.1` behind a local reverse proxy |
| `KOFRA_PORT` | `8080` | Port to listen on |
| `KOFRA_PUBLIC_URL` | — | The address people use, e.g. `https://apps.example.com`. Needed behind a proxy; turns on secure cookies for HTTPS and is used in the setup link |
| `KOFRA_BASE_PATH` | — | Serve the store under a path such as `/store` when it shares an address with another site. Can also be given as the path of `KOFRA_PUBLIC_URL`. See [HTTPS and reverse proxies](https.md) |
| `KOFRA_TRUST_PROXY` | `loopback,linklocal,uniquelocal` | Which reverse proxies may pass on the visitor's address (`X-Forwarded-For`) and protocol. The default trusts this machine and private networks. `all` trusts any (only if a proxy on a public address is in front), `none` trusts none, or list addresses and ranges such as `10.0.0.0/8`. Sign-in limits are per visitor address, so an untrusted client must not be able to choose its own |
| `KOFRA_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `KOFRA_SESSION_DAYS` | `14` | How long people stay signed in |
| `KOFRA_SETUP_TOKEN` | random | Token for [first-run setup](/install/setup) |
| `KOFRA_DEMO` | `false` | Fill a new store with sample apps, for trying Kofra out |

## Data

| Setting | Default | Meaning |
| --- | --- | --- |
| `KOFRA_DATA_DIR` | `./.kofra-data` (packages: `/var/lib/kofra`, `C:\ProgramData\Kofra\data`) | Built-in database (`db/`), uploads (`files/`) and `secret.key` |
| `KOFRA_FILES_DIR` | `$KOFRA_DATA_DIR/files` | Put uploads elsewhere, e.g. on a larger disk |
| `KOFRA_IMPORT_DIRS` | — | Folders admins may [import installers from](/admin/folder-import), such as a mounted NAS share. Separate several with commas. Kofra only reads them |
| `KOFRA_SMBCLIENT_COMMAND` | `smbclient` | The Samba client Kofra runs to [import from SMB shares](/admin/folder-import#the-smb-add-on) on Linux. Set its full path if it isn't on the server's `PATH` |
| `DATABASE_URL` | — | `postgres://user:password@host:5432/kofra` to use an [external PostgreSQL](./database) |
| `KOFRA_SECRET` | random, in `secret.key` | Key that encrypts stored secrets (the AI API key). Set it when several servers share one database |

## Sign-in

| Setting | Meaning |
| --- | --- |
| `KOFRA_LDAP_*` | Directory sign-in. See [LDAP and Active Directory](./ldap) |

## Kofra Desktop

| Setting | Default | Meaning |
| --- | --- | --- |
| `KOFRA_IMPORT_BUILTIN` | `true` | With `DATABASE_URL` set and a built-in database folder present, copy its data into the empty PostgreSQL database once. `false` skips it. See [External PostgreSQL](/configure/database#moving-from-the-built-in-database) |
| `KOFRA_UPDATE_CHECK` | `true` | Look for newer Kofra releases on GitHub and show admins the update strip. `false` turns it off |
| `KOFRA_UPDATE_REPO` | `kofrahq/kofra` | GitHub repository (`owner/name`) releases are read from |
| `KOFRA_DESKTOP_UPDATES` | `true` | Kofra Desktop updates itself through this store: it asks the store for new versions, and the store downloads each one once and passes it on. `false` turns it off |
| `KOFRA_DESKTOP_UPDATE_URL` | _(latest release)_ | Only for a store that can't reach GitHub: an internal folder holding `latest.json` and the Kofra Desktop update files from a release. Copy them from the release as they are; their signatures are checked by the app |
| `KOFRA_SCANCENTRAL_CLIENT` | `scancentral` | The Fortify ScanCentral SAST client that code scans run, by name or full path |
| `KOFRA_SOURCEANALYZER` | `sourceanalyzer` | Fortify's `sourceanalyzer` for [scans on this server](/admin/code-scanning#fortify-on-this-server-sourceanalyzer), by name or full path |
| `KOFRA_FPRUTILITY` | _(next to `sourceanalyzer`)_ | Fortify's `FPRUtility`, which counts each scan's issues the way Fortify's reports do. Without it, Kofra counts from the results file |
| `KOFRA_BIRT_REPORT_GENERATOR` | _(none)_ | Fortify's `BIRTReportGenerator`, for a PDF report with each scan on this server. No PDF without it |
| `KOFRA_DESKTOP_URL` | _(latest release)_ | Where the store's **Kofra Desktop** page sends people to download the app. By default the buttons download the latest installer directly; point this at an internal mirror if people can't reach GitHub |

## Advanced

| Setting | Meaning |
| --- | --- |
| `KOFRA_CONFIG` | Path of the settings file |
| `KOFRA_HOME` | Folder containing `web/` and `migrations/` (set by the packages) |
| `KOFRA_WEB_ROOT` | Serve the web UI from another folder |
| `KOFRA_MIGRATIONS_DIR` | Read migrations from another folder |
