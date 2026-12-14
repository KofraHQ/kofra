# Backups and restore

Everything Kofra knows is in the **data folder** and the **settings file**:

| Install | Data folder | Settings file |
| --- | --- | --- |
| `.deb` | `/var/lib/kofra` | `/etc/kofra/kofra.env` |
| `.msi` | `C:\ProgramData\Kofra\data` | `C:\ProgramData\Kofra\kofra.env` |
| Docker | The volume mounted on `/var/lib/kofra` | Your `-e` options or env file |

The data folder includes `secret.key`. Back it up with the rest: without it, stored secrets
such as the AI API key can't be read and must be entered again.

## Built-in database

Stop Kofra, copy the folder, start Kofra:

```bash
sudo systemctl stop kofra
sudo tar -czf kofra-backup-$(date +%F).tgz -C /var/lib kofra -C /etc kofra
sudo systemctl start kofra
```

```powershell
Stop-Service Kofra
Compress-Archive C:\ProgramData\Kofra "D:\Backups\kofra-$(Get-Date -Format yyyy-MM-dd).zip"
Start-Service Kofra
```

```bash
docker stop kofra
docker run --rm -v kofra-data:/data -v "$PWD":/backup alpine tar -czf /backup/kofra.tgz -C /data .
docker start kofra
```

## External PostgreSQL

Back up the database with `pg_dump` (Kofra can keep running) and the files folder with your
usual file backup:

```bash
pg_dump -Fc -d "$DATABASE_URL" -f kofra.dump
rsync -a /var/lib/kofra/files/ backup:/kofra-files/
```

## Restore

1. Stop Kofra.
2. Put the data folder back. On Linux it must be owned by `kofra:kofra`:
   `sudo chown -R kofra:kofra /var/lib/kofra`.
3. Start Kofra.

For an external database, `pg_restore` the dump into an empty database first.
