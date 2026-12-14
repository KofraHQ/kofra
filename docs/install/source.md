# From source

Use this on systems without a package, or to run a build of your own. You need Node.js 22 or
newer.

```bash
git clone https://github.com/vineetjk/kofra && cd kofra
npm ci
npm run build
KOFRA_DATA_DIR=/srv/kofra node dist/kofra/server.mjs serve
```

`dist/kofra` is self-contained: it holds the server bundle, the web UI and the migrations, and
needs only Node.js. Copy it to another machine and run it there.

To keep it running, use your init system. A minimal systemd unit:

```ini
[Unit]
Description=Kofra app store
After=network-online.target

[Service]
User=kofra
Environment=KOFRA_CONFIG=/etc/kofra/kofra.env
ExecStart=/usr/bin/node /opt/kofra/server.mjs serve
Restart=on-failure

[Install]
WantedBy=multi-user.target
```

For development with automatic reloads, see [Development](/contributing/development).
