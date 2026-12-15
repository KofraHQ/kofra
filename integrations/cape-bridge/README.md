# Kofra ↔ CAPE bridge

Runs every file waiting for approval in your Kofra store through a [CAPE](https://github.com/kevoreilly/CAPEv2)
sandbox, and sends Kofra every internet address the file contacted. Approvers then see the sandbox's results next to
Kofra's own network check, marked **Sandbox run**.

```
 Kofra store ──(1) files waiting──▶ bridge ──(2) submit──▶ CAPE ──▶ Windows VM (isolated network)
      ▲                                │◀──(3) report ─────┘
      └────────(4) connections ────────┘
```

The bridge is one Python file using only the standard library (Python 3.8 or later). It runs on the CAPE server, not
on the Kofra server, and Kofra needs nothing extra.

## What you need

- **A separate Linux server for CAPE**, never the Kofra server. It runs software nobody has approved yet.
  - Ubuntu LTS, on bare metal or a VM with nested virtualisation (KVM).
  - 4 or more CPU cores, 16 GB of RAM or more (each analysis VM takes 2–4 GB), and 200 GB of disk.
- **A Windows licence** for the analysis VM, plus macOS or Linux guests if you review apps for those.
- **About a day** to set up CAPE the first time.

## 1. Install CAPE

**Step by step:** [CAPE-SETUP.md](CAPE-SETUP.md) walks through the whole install, from an empty Linux machine to a
first test run. It follows CAPE's own guide at [capev2.readthedocs.io](https://capev2.readthedocs.io), whose installation chapter covers the
host (KVM and CAPE's installer scripts) and the Windows guest (its agent, and the settings that keep analysis
working). Choices that matter for Kofra:

- **Network.** Give the guest an isolated network. Pick one of these routings in CAPE's `routing.conf`:
  - **InetSim (recommended).** A fake internet that answers every request, so you see every address the app tries
    without any data leaving. Some apps stop early when the "internet" doesn't behave like the real one; that's
    rare for installers.
  - **No internet** (`route = none`). You still see the DNS lookups and connection attempts.
  - **Internet through a VPN or a dedicated line** shows the most, because the app gets real answers, but the app's
    data really does leave. Only with your security team's agreement.
- **Inside the guest:**
  - Install what the apps you review need (.NET runtimes, Visual C++ redistributables).
  - Turn off Windows Update and telemetry as far as you can, so the guest's own traffic stays small.
  - Take the snapshot CAPE restores before every run.
- **Keep CAPE's web and API ports** (8000 by default) reachable only from the CAPE machine itself, or from a management
  network. The bridge runs on the same machine, so `http://127.0.0.1:8000` is enough.

Before going further, check CAPE works on its own: submit a harmless program in its web interface and open the
report's **Network** tab.

## 2. Turn on CAPE's API

In CAPE's `api.conf`, make sure these are enabled:
- file submission (`[filecreate]`)
- task status (`[taskstatus]`)
- the JSON report (`[taskreport]`)

Then decide on authentication:

- **With token authentication on** (recommended when anything other than the bridge can reach CAPE), set
  `token_auth_enabled = yes` and get the bridge a token:

  ```bash
  curl -d "username=<CAPE user>&password=<password>" http://127.0.0.1:8000/apiv2/api-token-auth/
  ```

  The answer's `token` goes in `CAPE_TOKEN`.

- CAPE's API allows **5 requests a minute** per user by default. The bridge makes one status request per file it's
  waiting on, every `BRIDGE_POLL_SECONDS`. Raise the limit for the bridge's user in CAPE's admin page, or poll less
  often, if several releases wait at once.

## 3. Make a Kofra sandbox token

In Kofra, signed in as an admin, go to **Account → API tokens**, choose **Sandbox: report what files contact**, and
create the token.

A sandbox token can only:
- list files waiting for approval,
- download them,
- report on them.

It can't browse the store, publish or change anything else, even though an admin made it. Create it under an admin
account that will stay: if that person stops being an admin, the token stops working.

## 4. Install the bridge

On the CAPE server:

```bash
sudo useradd --system --home /var/lib/kofra-cape-bridge --shell /usr/sbin/nologin kofra-cape
sudo install -d -o kofra-cape -g kofra-cape /opt/kofra-cape-bridge /var/lib/kofra-cape-bridge /var/lib/kofra-cape-bridge/work
sudo install -m 755 kofra_cape_bridge.py /opt/kofra-cape-bridge/
sudo install -m 600 kofra-cape-bridge.env.example /etc/kofra-cape-bridge.env
sudo nano /etc/kofra-cape-bridge.env     # KOFRA_URL, KOFRA_SANDBOX_TOKEN, CAPE_URL, CAPE_TOKEN
```

Every setting is explained in [kofra-cape-bridge.env.example](kofra-cape-bridge.env.example).

## 5. Record the guest's own traffic (baseline)

Windows talks to the internet on its own: updates, certificate checks, time. Without a baseline, every report lists
those addresses and approvers learn to ignore the list. To leave them out:

1. Submit a harmless program in CAPE's web interface, for example a copy of `notepad.exe` or a "hello world" you built
   yourself, with the same machine and timeout the bridge uses.
2. When it has finished, note its task id and record what it contacted:

   ```bash
   sudo systemd-run --pty --wait --collect -p EnvironmentFile=/etc/kofra-cape-bridge.env -p User=kofra-cape \
     python3 /opt/kofra-cape-bridge/kofra_cape_bridge.py baseline <task id>
   ```

   `systemd-run` reads the settings file the same way the service will, so it works although only root can read the
   file.

3. **Read `/var/lib/kofra-cape-bridge/ignore.txt` yourself.** Everything in it is left out of every report, for every
   app, so remove anything that isn't plainly the operating system. Run a baseline again after you change the guest
   image.

To see what a single finished task would report, use `show <task id>` instead of `baseline`.

## 6. Try it, then run it as a service

Upload a test release to an app that goes through approval, then run one round without sending anything to Kofra:

```bash
sudo systemd-run --pty --wait --collect -p EnvironmentFile=/etc/kofra-cape-bridge.env -p User=kofra-cape \
  python3 /opt/kofra-cape-bridge/kofra_cape_bridge.py --once --dry-run
```

The first round submits the file. Run it again after CAPE has finished (a few minutes) to see the report it would
send. When it looks right, start the service:

```bash
sudo install -m 644 kofra-cape-bridge.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now kofra-cape-bridge
journalctl -u kofra-cape-bridge -f
```

## How it behaves

- **Each file once.** The state file records what was submitted, so a restart doesn't submit files again. Once a file
  has a sandbox report, Kofra stops listing it.
- **Checksums first.** Files are checked against the SHA-256 Kofra recorded before they go to CAPE. The local copy is
  deleted as soon as CAPE has it.
- **Failed analyses** are submitted once more (`BRIDGE_RETRIES`), then left. A task still unfinished after
  `BRIDGE_GIVE_UP_HOURS` counts as failed. Approvers then see no sandbox result for that file, only Kofra's own check.
- **Files over `BRIDGE_MAX_MB`** are skipped and logged.
- **What's reported:**
  - Connections (TCP, UDP, HTTP), with the name each address was looked up as.
  - Names looked up even if never connected to.
  - Connection attempts that got no answer.
- **What's left out:**
  - Multicast and broadcast traffic.
  - The sandbox's own private network.
  - Everything in your ignore list.
- **Kofra's verdict.** Kofra treats an address a sandbox saw as **Not allowed** unless it's on the store's allowed
  list. Schema and certificate hosts aren't waved through as they are in Kofra's own check: if a program contacted
  one, approvers see it.

## Limits

A sandbox shows what an app did in a few minutes in a VM. It doesn't show:
- what an app does only after someone signs in,
- what it does days later,
- what it does when it detects that it's in a VM, which some apps check for.

The sandbox narrows the gap. Blocking unknown addresses at your firewall is what actually keeps data in.

When many names share one IP (InetSim answers every name with the same address), connections to that IP can't be told
apart by name. The DNS lookups are listed separately, and they're what to read in that case.

## Tests

```bash
python3 -m unittest -v
```

The tests run fake Kofra and CAPE servers; no CAPE install is needed.
