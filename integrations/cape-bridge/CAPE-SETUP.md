# Setting up a CAPE sandbox for Kofra

How to build a CAPE sandbox for the [Kofra ↔ CAPE bridge](README.md), from an empty Linux machine to a first test
run. It follows [CAPE's own documentation](https://capev2.readthedocs.io); when the two differ, CAPE's documentation
wins, because CAPE changes faster than this page. Settings marked **check** should be compared with CAPE's default
config files, which list every option.

Expect about a day the first time.

## 0. What you need

- **A dedicated Linux machine.** Never the Kofra server: it runs software nobody has approved yet. Bare metal is best.
  A VM only works if it supports nested virtualisation (KVM inside it).
- **Ubuntu LTS.** CAPE's documentation uses the latest LTS for all its examples.
- **Hardware:** 4 or more CPU cores, 16 GB of RAM or more (each Windows guest takes 2–4 GB), and 200 GB of disk or
  more. CAPE keeps 50 GB free by default.
- **A Windows 10 (or later) installer and licence** for the analysis VM.

## 1. Install KVM

On the host:

```bash
git clone https://github.com/kevoreilly/CAPEv2.git
cd CAPEv2/installer
```

1. **Edit `kvm-qemu.sh` first:** replace every `<WOOT>` in it with 4 characters. For a lab, any 4 characters work. To
   hide the VM better from malware that looks for sandboxes, use real hardware values from `acpidump`.
2. Install KVM:

   ```bash
   sudo chmod a+x kvm-qemu.sh
   sudo ./kvm-qemu.sh all <your-username> | tee kvm-qemu.log
   ```

3. **Reboot.**
4. Install the graphical VM manager, then **reboot again**:

   ```bash
   sudo ./kvm-qemu.sh virtmanager <your-username> | tee kvm-qemu-virt-manager.log
   ```

Don't upgrade these packages with `apt` later. If something breaks, reinstall it with the script.

## 2. Install CAPE

```bash
sudo chmod a+x cape2.sh
sudo ./cape2.sh base cape | tee cape.log
```

Then **reboot**. The script:

- installs CAPE to `/opt/CAPEv2`,
- creates a `cape` system user,
- installs CAPE's Python dependencies with `uv`,
- sets up four services: `cape`, `cape-processor`, `cape-web` and `cape-rooter`.

Each service's log is in `journalctl -u <service>`. To run a CAPE command yourself, use
`sudo -u cape uv run --no-sync <command>` from `/opt/CAPEv2`.

## 3. Create an isolated network

- In virt-manager, choose **Edit → Connection Details → +**, mode **Isolated**, for example `virbr1` on
  `192.168.56.0/24`. The host gets `192.168.56.1` on it.
- **Don't use KVM's default network, `192.168.122.0/24`.** Malware checks for it to detect a sandbox.
- CAPE doesn't support DHCP, so the guest gets a fixed address (next step).

## 4. Build the Windows guest

Create a Windows 10 VM in virt-manager:

- disk format **QCOW2**, which snapshots need;
- network on the isolated network from step 3.

Inside Windows:

1. **Fixed address.** For example IP `192.168.56.101`, mask `255.255.255.0`, gateway and DNS `192.168.56.1` (the host).
2. **Turn off:**
   - Windows Firewall, completely;
   - Windows Update: in Services, set it to **Disabled**, then **Stop** it;
   - Teredo, in an administrator prompt: `netsh interface teredo set state disabled`;
   - Microsoft Defender and UAC (see CAPE's guest configuration pages);
   - in `gpedit.msc`, enable **Computer Configuration → Administrative Templates → Network → DNS Client → Turn off
     Multicast Name Resolution**, and **Computer Configuration → Administrative Templates → System → Internet
     Communication Management → Restrict Internet Communication**.

   Besides keeping analysis working, this cuts Windows' own background traffic, which would otherwise show up in every
   report Kofra's approvers read.
3. **Install Python 3** (64-bit 3.14 is recommended; 3.10 or later works) and tick **Add Python to PATH**. For
   screenshots in reports, also run `python -m pip install Pillow`.
4. **Install what the apps you review need to run:** .NET runtimes, Visual C++ redistributables, and 7-Zip under
   Program Files (CAPE uses it to open archives). Turn off automatic updates in anything you install.
5. **Set up CAPE's agent**, which runs each file inside the VM:
   1. Copy `CAPEv2/agent/agent.py` into the VM and rename it to something innocent, such as `pizza.pyw`. Ending it in
      `.pyw` hides its window, and the name doesn't tell malware it's in a sandbox.
   2. Open **Task Scheduler → Create Basic Task**. Give it an ordinary name, set the trigger to **When I log on**, and
      the action to **Start a program**, pointing at the agent.
   3. In the task's **Properties → General**, tick **Run with highest privileges**. The agent must run elevated.
6. **Check it from the host:**

   ```bash
   ping 192.168.56.101
   curl 192.168.56.101:8000    # the agent answers
   ```

## 5. Take the snapshot

CAPE restores this snapshot before every analysis.

1. Restart the guest and wait until Windows is fully up and the agent is running.
2. While it's **running**, take the snapshot on the host:

   ```bash
   virsh snapshot-create-as --domain "win10" --name "clean"
   ```

3. Shut the guest down.

Keep one snapshot per VM: extra ones cause "No snapshot found for virtual machine" errors (`virsh snapshot-list` and
`virsh snapshot-delete` tidy them up). After any change to the guest, take the snapshot again.

## 6. Configure CAPE

Put your changes in `/opt/CAPEv2/custom/conf/`, in files named like the ones in `/opt/CAPEv2/conf/`, holding only the
settings you change. Every option and its default is in `/opt/CAPEv2/conf/default/`.

**`cuckoo.conf`**

```ini
[cuckoo]
machinery = kvm

[resultserver]
# The host's address on the isolated network.
ip = 192.168.56.1
```

**`kvm.conf`**: one section per VM, named exactly as `virsh list --all` shows it. **Check** the field names against
`conf/default/kvm.conf.default`.

```ini
[kvm]
machines = win10
interface = virbr1

[win10]
label = win10
platform = windows
ip = 192.168.56.101
arch = x64
snapshot = clean
```

**`routing.conf`**: what the guest can reach while a file runs. **Check** the option names against
`conf/default/routing.conf.default`.

| Routing | What you get |
| --- | --- |
| None | No internet. Every DNS lookup and connection attempt is still recorded. The safe place to start |
| InetSim | A fake internet that answers every request, so apps go further and show more, with nothing leaving. The recommended next step |
| Internet, VPN | Real answers, so the most behaviour, but the app's data really leaves. Only with your security team's agreement |

**`api.conf`**: enable file submission, task status and the JSON report, which the Kofra bridge uses. Turn on
`token_auth_enabled` if anything other than the bridge can reach CAPE.

Then restart the services:

```bash
sudo systemctl restart cape cape-processor cape-web cape-rooter
```

## 7. Test it

1. On the host, open CAPE's web interface at `http://127.0.0.1:8000`. Keep this port reachable only from the CAPE
   machine or a management network, never your office network.
2. Submit a harmless program, such as a copy of `notepad.exe`, and watch the analysis run.
3. Open the report's **Network** tab. What you see there is the guest's own background traffic.

That clean run is also the **baseline** for the bridge. Note its task id, and carry on with
[the bridge's setup](README.md#2-turn-on-capes-api).

## When it doesn't work

| Symptom | Usual cause |
| --- | --- |
| Analyses time out | The agent isn't running elevated, or the snapshot was taken with the VM shut down |
| Analyses finish with no results | `[resultserver] ip` isn't the host's address on the isolated network |
| "No snapshot found for virtual machine" | More than one snapshot, or the snapshot name in `kvm.conf` doesn't match |
| Every report lists Microsoft addresses | Windows' own traffic: redo the firewall, Update and policy steps in section 4, then record a baseline for the bridge |
| The guest can't reach the host | It's on the wrong network, or its address is on a different subnet from the host's |
