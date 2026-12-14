# Settings reference

Kofra has two kinds of settings:

- **Server settings**: environment variables, usually kept in a settings file. They need a
  restart.
- **Store settings**: name, branding and policies, changed in the web UI under
  **Admin → Settings**. They apply immediately. See
  [Store settings and branding](/admin/settings).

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
| `KOFRA_LOG_LEVEL` | `info` | `debug`, `info`, `warn` or `error` |
| `KOFRA_SESSION_DAYS` | `14` | How long people stay signed in |
| `KOFRA_SETUP_TOKEN` | random | Token for [first-run setup](/install/setup) |
| `KOFRA_DEMO` | `false` | Fill a new store with sample apps, for trying Kofra out |

## Data

| Setting | Default | Meaning |
| --- | --- | --- |
| `KOFRA_DATA_DIR` | `./.kofra-data` (packages: `/var/lib/kofra`, `C:\ProgramData\Kofra\data`) | Built-in database (`db/`), uploads (`files/`) and `secret.key` |
| `KOFRA_FILES_DIR` | `$KOFRA_DATA_DIR/files` | Put uploads elsewhere, e.g. on a larger disk |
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
| `KOFRA_UPDATE_REPO` | `vineetjk/kofra` | GitHub repository (`owner/name`) releases are read from |
| `KOFRA_DESKTOP_URL` | `https://github.com/vineetjk/kofra/releases/latest` | Where the store's **Kofra Desktop** page sends people to download the app. Point it at an internal mirror if people can't reach GitHub |

## Advanced

| Setting | Meaning |
| --- | --- |
| `KOFRA_CONFIG` | Path of the settings file |
| `KOFRA_HOME` | Folder containing `web/` and `migrations/` (set by the packages) |
| `KOFRA_WEB_ROOT` | Serve the web UI from another folder |
| `KOFRA_MIGRATIONS_DIR` | Read migrations from another folder |
