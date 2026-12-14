# Windows (.msi)

## Install

Download `kofra-<version>-x64.msi` from the
[Releases page](https://github.com/vineetjk/kofra/releases) and run it as an administrator, or
install silently:

```powershell
msiexec /i kofra-0.1.0-x64.msi /qn
```

The installer:

- installs Kofra to `C:\Program Files\Kofra` with its own Node.js runtime;
- registers and starts the **Kofra** Windows service (automatic start, restarts on failure);
- opens TCP port 8080 in Windows Firewall (rule name *Kofra app store*);
- creates `C:\ProgramData\Kofra\kofra.env` (settings), `C:\ProgramData\Kofra\data` (database and
  files) and `C:\ProgramData\Kofra\logs`;
- adds **Kofra** to the Start menu: open the store, open the settings file, open the data folder.

The setup link is in **`C:\ProgramData\Kofra\data\setup-link.txt`** and in the service log. The
file is deleted once setup is complete. Continue with [First-run setup](./setup).

## Managing the service

```powershell
Get-Service Kofra
Restart-Service Kofra            # after editing kofra.env
Get-Content C:\ProgramData\Kofra\logs\kofra-service.out.log -Tail 50
```

The service runs as LocalSystem. To use a less privileged account, change it in
**Services → Kofra → Log On** and give that account Modify rights on `C:\ProgramData\Kofra`.

If you change `KOFRA_PORT`, update the *Kofra app store* firewall rule to match.

## Uninstall

**Settings → Apps → Kofra → Uninstall** removes the program. Your data in
`C:\ProgramData\Kofra` is kept; delete that folder to remove it too.
