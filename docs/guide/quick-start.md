# Quick start

This runs a Kofra store on your own computer with sample apps, so you can click around before
installing it on a server.

## Option 1: Docker

```bash
docker run -d --name kofra -p 8080:8080 -e KOFRA_DEMO=1 \
  -v kofra-data:/var/lib/kofra ghcr.io/vineetjk/kofra:latest
docker logs kofra
```

The log prints a **setup link**. Open it.

## Option 2: from source

You need [Node.js 22](https://nodejs.org) or newer.

```bash
git clone https://github.com/vineetjk/kofra && cd kofra
npm ci
npm run dev:demo
```

Open the setup link printed in the terminal.

## Create the store

The setup wizard takes a minute:

1. **Store:** give it a name, for example *Acme Tools*.
2. **Appearance:** pick a brand colour. The preview on the right updates as you go.
3. **Admin:** your name, email and a password of at least 12 characters.
4. **AI (optional):** skip it for now, or see [AI assistant](/configure/ai).

With `KOFRA_DEMO=1` the store is filled with sample apps, releases, ratings and install
history.

## Things to try

| Try | Where |
| --- | --- |
| See the store as a Windows, Linux or Android user | **All apps** → device picker, or open the store on your phone |
| Download an app | Any app page → the download button offers the build for your device |
| Publish a release | **My apps** → an app → **Manage** → drop in a file named like `tool-1.0.0-x64.msi` |
| Feature an app on Discover | An app page → **Feature** (admins) |
| Send telemetry | **My apps** → an app → **Insights** → copy the snippet, see [Telemetry](/telemetry/) |
| Add a person | **Admin → People → Add person** |

## Next

- [Install on a server](/install/)
- [Publish your first app](/publish/)
