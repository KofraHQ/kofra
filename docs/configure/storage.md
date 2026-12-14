# File storage (S3 and compatible)

Release files are kept on the server's disk by default, in `KOFRA_FILES_DIR` (`<data dir>/files`). That's the simplest setup and fine for one server.

If you'd rather keep them in a bucket, Kofra can store files on any **S3-compatible** service: Amazon S3, MinIO, Cloudflare R2, Backblaze B2, Wasabi or Ceph. It's optional and off until you set a bucket. Nothing extra needs installing.

## Turn it on

Create a bucket and an access key that can read, write and list that bucket, then add to the [settings file](/configure/settings) and restart:

```ini
KOFRA_S3_BUCKET=kofra-files
KOFRA_S3_REGION=eu-west-1
KOFRA_S3_ACCESS_KEY=AKIA...
KOFRA_S3_SECRET_KEY=change-me
```

For a service other than Amazon S3, add its address:

```ini
# MinIO
KOFRA_S3_ENDPOINT=https://minio.internal:9000
# Cloudflare R2
KOFRA_S3_ENDPOINT=https://<account-id>.r2.cloudflarestorage.com
KOFRA_S3_REGION=auto
```

| Setting | Default | Notes |
| --- | --- | --- |
| `KOFRA_S3_BUCKET` | — | Required |
| `KOFRA_S3_ACCESS_KEY` / `KOFRA_S3_SECRET_KEY` | — | Required |
| `KOFRA_S3_REGION` | `us-east-1` | Use `auto` for R2 |
| `KOFRA_S3_ENDPOINT` | Amazon S3 | The service's address |
| `KOFRA_S3_PREFIX` | empty | A folder inside the bucket, so one bucket can serve several stores |
| `KOFRA_S3_PATH_STYLE` | on with an endpoint | `https://host/bucket/key` instead of `https://bucket.host/key`. MinIO needs it |

**Settings → File storage** shows where files are being kept.

## How it works

- Files are named by their SHA-256, the same as on local disk, so uploading the same file twice stores it once.
- An upload arrives at Kofra first, is checked and hashed, then goes to the bucket. Large files are sent in 16 MB parts.
- Downloads still go through Kofra, so sign-in, [private apps](/admin/teams) and download counts work the same. Keep the bucket private; nobody needs direct access.
- If a file isn't in the bucket but is still in the local files folder, Kofra reads it from there. That's what keeps an existing store working while you move over.

## Move existing files

After turning S3 on, copy what's already on the server:

```sh
kofra copy-files-to-s3
```

It checks the bucket settings, uploads every file that isn't there yet and tells you how many it copied. It's safe to run again. The local files aren't deleted: once downloads work and you've made a backup, you can remove the folder yourself.

## Backups

The database backup that Kofra takes before an upgrade doesn't include files in a bucket. Use your storage provider's versioning or replication for those.
