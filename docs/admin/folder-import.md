# Import from a folder

Many teams already keep their installers in a shared place: a NAS share laid out by platform and category, an S3
bucket, or a drive of old versions. Kofra can bring them into the store in one go. It reads the folder and file names to
work out each app and version, shows you what it found, and imports only what you pick. It can also watch the place and
import new installers as they appear.

Everything here is in **Console → Import from a folder**. Only admins see that page.

## Where Kofra can import from

The page has a tab for each kind of place. Kofra only lists and reads in all three; it never writes, renames or deletes
anything there, so give it an account that can only read.

### A folder on the Kofra server

Kofra only reads folders the server allows. Set `KOFRA_IMPORT_DIRS` to one or more folders on the Kofra server,
separated by commas, for example a NAS share mounted at `/mnt/nas/installers`:

```bash
KOFRA_IMPORT_DIRS=/mnt/nas/installers,/srv/old-releases
```

You can set it in **Console → Server**, under **File storage**, or in the server's environment. Admins can then import
from these folders and any folder inside them. Kofra doesn't follow links that lead out of them. Mount the share
read-only if you like. Without `KOFRA_IMPORT_DIRS` this tab is off, and the S3 and SMB tabs still work.

With Docker, mount the share into the container and give the path inside it:

```bash
docker run -v /mnt/nas/installers:/imports:ro -e KOFRA_IMPORT_DIRS=/imports …
```

### An S3 bucket

Amazon S3 or any S3-compatible store, such as MinIO, Cloudflare R2, Backblaze B2 or Wasabi. Kofra connects straight to
it; nothing has to be mounted.

| Field | What to give |
| --- | --- |
| Bucket | The bucket's name. |
| Folder in the bucket | Optional. A prefix such as `nas/installers`; Kofra looks only below it. |
| Endpoint | The store's address, such as `https://minio.internal:9000`. Leave it empty for Amazon S3. |
| Region | The bucket's region, such as `eu-west-1`. Most other stores accept `us-east-1`. |
| Access key, Secret key | A key that can list the bucket and read its files, and nothing more. |

On Amazon S3, a policy that allows `s3:ListBucket` on the bucket and `s3:GetObject` on its objects is enough. Files in a
bucket are complete once they appear, so Kofra doesn't wait a minute before importing them, as it does for folders.

### An SMB share

A Windows file share or a NAS share over SMB, read without mounting it. Give the share and folder as
`\\nas.local\installers\Windows` or `nas.local/installers/Windows`, with the port after the server's name
(`nas.local:4450/installers`) if it isn't the usual 445. Then give the user name and password of an account that can
read the share, and its domain if it has one. Folders the account can't open are left out of the list.

#### The SMB add-on

On Linux, Kofra reads SMB shares with Samba's `smbclient`. It's an add-on, so the main install stays small and its
security scan stays clean; folders on the server and S3 buckets work without it. Until it's there, the **SMB share**
tab says the add-on isn't installed and shows the steps for your install:

| Kofra installed with | Add the SMB add-on |
| --- | --- |
| Docker | Use the image `ghcr.io/vineetjk/kofra:smb` (or `:<version>-smb`) in place of `ghcr.io/vineetjk/kofra`, with the same volume and settings. See [Docker](/install/docker#smb-add-on) |
| `.deb` | `sudo apt install smbclient`. The package suggests it but doesn't install it |
| Anything else on Linux | Install Samba's client: `smbclient` on Debian and Ubuntu, `samba-client` on Fedora and RHEL |
| Windows (`.msi`) | Nothing to add. Windows reads the share itself, as below |

Kofra finds `smbclient` as soon as it's installed, without a restart; choose **Check again**. If it lives somewhere
unusual, set `KOFRA_SMBCLIENT_COMMAND` to its full path.

#### On a Windows server

Windows reads SMB shares itself, so Kofra reads `\\server\share\folder` like a folder, as the account its Windows
service runs as. There's no user name or password to give: grant that account read access to the share, or run the
Kofra service as an account that has it. Shares on another port than 445 can't be read this way.

### Passwords and keys

When you choose **Connect and look**, Kofra checks it can reach the place and saves the connection, so you can import
from it again or watch it. The secret key or password is stored encrypted, like the store's other secrets, and is never
shown again, not even to admins. To change other details later, choose **Edit** and leave the secret empty to keep the
saved one. **Forget** deletes the connection and its secret.

Kofra refuses addresses that point at cloud metadata services, and every connection is in the [audit log](./audit),
without its secret.

If Kofra can't connect, it says why: the server can't be reached, the user name, password or key was refused, the bucket
or share doesn't exist, the bucket is in another region, or the account can't read the folder.

## How Kofra reads a folder

```text
installers/
  Windows/                          platform
    Engineering/                    category
      Fleet-Flasher-2.4.1-x64.msi   app "Fleet Flasher", version 2.4.1, x64
      Fleet-Flasher-2.4.1-arm64.msi same release, arm64 file
  Linux/
    Engineering/
      fleet-flasher_2.4.1_amd64.deb same release, Linux file
    Tools/
      Drive Tuner/                  app folder
        5.1/                        version folder
          setup.deb
```

- **Platform:** a folder named Windows, Win, Mac, macOS, OSX, Linux, Ubuntu, Android, iOS or Firmware, at any level.
  Without one, the platform comes from the file's extension and name, the same way as for
  [uploads](/publish/platforms).
- **Category:** the first folder below the platform folder, such as `Engineering`. It becomes the app's category.
- **App:** from the file name, with the version, platform and CPU words and words like setup and installer taken out:
  `Fleet-Flasher-2.4.1-x64.msi` is **Fleet Flasher**. A folder with the app's name, or holding a file whose name says
  nothing (`setup.exe`), names the app instead.
- **Version:** from the file name (`2.4.1`, `v20.11.1`, `3.1.0-rc.2`), or from a folder named after it (`5.1/`).
- **CPU:** x64, arm64, x86 and so on, from the file name.

Files of the same app and version become one release, with a file for each platform and CPU. An app that already
exists in the store, by its short name or its name, gets the new versions. Anything else becomes a new app, owned by the
admin who imported it, with the folder's category. You can add a description, icon and screenshots afterwards from the
app's page.

The installers Kofra looks for are `.msi`, `.msix`, `.appx`, `.exe`, `.deb`, `.rpm`, `.AppImage`, `.snap`,
`.flatpak`, `.dmg`, `.pkg`, `.apk`, `.aab`, `.ipa`, `.vsix`, `.whl`, `.crx`, `.zip`, `.tar.gz` and firmware images
(`.bin`, `.hex`, `.img`, `.elf`, `.uf2`, `.fw`, `.dfu`). Hidden files, Synology's `@eaDir` and `#recycle` folders are
ignored.

## Check, then import

1. Type the folder's path and choose **Look in this folder**, or fill in the S3 or SMB tab and choose **Connect and look**.
   Nothing is imported yet.
2. Kofra lists every app and version it found, with its files, and whether the app is new or already in the store.
3. Anything it won't import is listed with the reason:
   - the version is already in the store, or the files were imported before;
   - the file has no version in its name or folder (rename it like `name-1.2.3.msi`, or put it in a folder named
     after the version);
   - the file isn't an installer, or changed in the last minute and may still be copying;
   - the app's type is turned off in the store, or a file is larger than the store's upload limit;
   - the store asks for source code with every release, which a folder of installers doesn't have.
4. Untick anything you don't want, choose whether imported releases go to the review queue, and choose **Import**.

Kofra copies each file into its own [storage](/configure/storage), so the folder can change or go away afterwards. The
same file in two places, such as `setup.msi` and `setup (1).msi`, is kept once. A large folder takes a while; you
can leave the page and come back.

## Review and checks

Imported releases are ordinary releases. They get the same file checks and [SBOM](/publish/sbom) as uploads, they show
**via import** in the review queue, and each one is in the [audit log](./audit) with the place it came from.

With **Send to the review queue** on (the default), every imported release goes through the
[approval flow](./review) for its app type, even though an admin imported it, and someone other than you has to
approve it. If you're the store's only reviewer, turn it off to publish the releases straight away.

## Watching a folder

Turn on **Watch** when you import, or later in **Where you've imported from**. Every 10 minutes Kofra
looks in each watched folder, bucket or share and imports what's new, the same way: new versions of apps it knows, and new apps. Files
that changed in the last minute wait for the next look, so an installer still being copied isn't imported half-way.

A watch imports as the admin who turned it on. If that person stops being an admin, the watch stops and the folder
shows why; turn it on again yourself to take it over. **Forget** removes a place from the list. The apps and releases
imported from it stay in the store.

## Limits

- A folder can hold up to 10,000 files, 8 folders deep. For more, import the folders inside it one at a time.
- Kofra reads names, not the files' contents, to work out apps and versions. A version in the installer's own
  metadata but not in its name is missed.
- Only one import runs at a time.
