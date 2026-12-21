# Troubleshooting

Start with the logs: `journalctl -u kofra -f` on Linux,
`C:\ProgramData\Kofra\logs\kofra-service.out.log` on Windows, `docker logs kofra` in Docker. Set
`KOFRA_LOG_LEVEL=debug` for more detail.

## Setup and sign-in

| Problem | What to check |
| --- | --- |
| The setup link says the token is wrong | Use the newest link: `setup-link.txt` in the data folder, or the log. The token itself is `KOFRA_SETUP_TOKEN` in the settings file if you set one, else `/var/lib/kofra/setup-token` (`.deb`) |
| *Cross-site request blocked* when saving | Kofra checks that changes come from its own address. Behind a proxy, forward `Host` (or `X-Forwarded-Host`) and set `KOFRA_PUBLIC_URL`. See [HTTPS](/configure/https) |
| Signed out straight after signing in over HTTPS | Set `KOFRA_PUBLIC_URL` to the `https://` address |
| *Too many sign-in attempts* | Ten failed sign-ins in 15 minutes pause sign-in for that name for a few minutes. Wait, or reset the password |
| Forgot the admin password | `sudo kofra reset-password admin@example.com` |
| LDAP users can't sign in | See *Testing the filter* in [LDAP](/configure/ldap). For `ldaps://` with an internal CA, set `NODE_EXTRA_CA_CERTS` |

## Publishing and downloads

| Problem | What to check |
| --- | --- |
| Uploads fail at around 1 MB or 100 MB | Raise the proxy's body limit (`client_max_body_size` in nginx) |
| *Files can be at most … MB* | Raise **Largest file people can upload** in **Admin → Settings** |
| *Version … already exists* | Versions are immutable. Publish a new version number |
| The download button says *See downloads* | No file in the latest release matches the visitor's device. Check the platform of each file on **Manage**, or name files as in [Platform detection](/publish/platforms) |
| A release stays *In review* | Its approvers need to approve it in **Admin → Approvals**. **Approvals** on the app's Manage page shows which step it's at and who approves it |

## Telemetry

| Problem | What to check |
| --- | --- |
| `401 Missing or invalid ingest key` | Copy the key again from **Insights**. Replacing the key stops the old one |
| `429 Too many events` | An app can send 1,200 events a minute. Batch events, or track fewer |
| Nothing appears in the browser | The page must be able to reach the store (CORS is allowed for any origin). Check the browser's network tab |
| The Live panel stays on *Waiting for events* | A proxy is buffering server-sent events. See the nginx example in [HTTPS](/configure/https) |
| Users count is too high in Node.js | Node.js has no storage for a device ID; pass a stable `deviceId` to `init`. See [JavaScript SDK](/telemetry/javascript) |

## Kofra Desktop

| Problem | What to check |
| --- | --- |
| *The downloaded file doesn't match the store's checksum* | The file changed on the way (a proxy rewriting downloads, or a corrupted file on the server). The file is deleted and nothing runs |
| A `.deb` opens the software centre instead of installing | `pkexec` isn't installed, or `apt-get` isn't available |
| macOS says it can't check Kofra Desktop for malware | The Mac app isn't notarised yet. Install with `brew install vineetjk/tap/kofra-desktop`, or choose **Open Anyway** in **System Settings → Privacy & Security**; see [Install on macOS](/download#install-on-macos) |
| macOS says an app installed from the store is from an unidentified developer | That build wasn't signed and notarised by its publisher. Choose **Open Anyway** in **System Settings → Privacy & Security** the first time |
