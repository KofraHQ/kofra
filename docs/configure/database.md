# External PostgreSQL

The built-in database suits most stores. Use an external PostgreSQL 13 or newer when you want
managed backups, high availability, or more than one Kofra server.

```ini
DATABASE_URL=postgres://kofra:secret@db.example.com:5432/kofra
```

Create the database and user first:

```sql
CREATE USER kofra WITH PASSWORD 'secret';
CREATE DATABASE kofra OWNER kofra;
```

Kofra creates its tables on start and applies new migrations after every upgrade. Run
`kofra migrate` to apply them without starting the server.

## Several servers

With an external database you can run several Kofra servers behind a load balancer:

- all servers need the same `KOFRA_SECRET`, or they can't read each other's encrypted
  settings;
- `KOFRA_FILES_DIR` must be shared storage (NFS, SMB) mounted on every server;
- live telemetry streams are per server, so use sticky sessions for the Insights page.

## Moving from the built-in database

Kofra moves your data for you. Create an empty database as above, set `DATABASE_URL`, and
restart. On start Kofra sees the built-in database folder (`<data folder>/db`) and an empty
PostgreSQL database, and:

1. copies the built-in database to a working copy, so the original isn't touched;
2. brings it up to date with this version's migrations;
3. copies every table into PostgreSQL in one transaction and checks the row count of each one;
4. only then renames the original folder to `db.imported-<date-time>`, and carries on starting.

People, apps, releases, reviews, tokens, statistics and settings all come across. Uploaded files
stay where they are, in the files folder, and the `secret.key` keeps working. The renamed folder
is your backup: delete it when you're happy. It isn't deleted for you, and it's never imported
twice.

If anything fails, Kofra stops with the reason and changes nothing: the built-in folder stays as
it was, so fix the problem (a wrong password, a missing permission) and start again. If the
PostgreSQL database already has a store in it, nothing is copied and Kofra tells you why.
Set `KOFRA_IMPORT_BUILTIN=false` to skip the step entirely.

Stop the old server before you switch, so the built-in database isn't being written to while it's
copied. `kofra migrate` performs the same step if you'd rather run it by hand first.
