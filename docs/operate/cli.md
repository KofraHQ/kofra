# Command line

The `.deb` installs a `kofra` command. On Windows, run the bundled Node.js with the settings
file set:

```powershell
$env:KOFRA_CONFIG = "C:\ProgramData\Kofra\kofra.env"
& "C:\Program Files\Kofra\node\node.exe" "C:\Program Files\Kofra\server.mjs" version
```

In Docker: `docker exec kofra kofra <command>`.

| Command | What it does |
| --- | --- |
| `kofra serve` | Runs the server. This is what the service runs |
| `kofra migrate` | Applies database migrations and exits |
| `kofra reset-password <email>` | Gives a local account a new random password, prints it, and signs that person out everywhere |
| `kofra version` | Prints the version |

Run commands as the service user so file ownership stays correct, e.g.
`sudo -u kofra kofra migrate`. `reset-password` works with `sudo kofra …` too.
