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

There is no automatic migration yet. Start the new server with `DATABASE_URL` set, then
re-publish apps from CI, or contact the project for help with a one-off copy.
