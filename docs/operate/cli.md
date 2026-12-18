# Command line

The `.deb` installs a `kofra` command. On Windows, run the bundled Node.js with the settings
file set:

```powershell
$env:KOFRA_CONFIG = "C:\ProgramData\Kofra\kofra.env"
& "C:\Program Files\Kofra\node\node.exe" "C:\Program Files\Kofra\server.mjs" version
```

In Docker: `docker exec -it kofra node /opt/kofra/server.mjs <command>` (the image has no `kofra` command).

| Command | What it does |
| --- | --- |
| `kofra serve` | Runs the server. This is what the service runs |
| `kofra migrate` | Applies database migrations and exits |
| `kofra reset-password <email>` | Sets a new password for a local account and signs that person out everywhere. Type the password twice when asked, or pipe it in (see below). Nothing is printed |
| `kofra version` | Prints the version |

Run commands as the service user so file ownership stays correct, e.g.
`sudo -u kofra kofra migrate`. `reset-password` works with `sudo kofra …` too.

`reset-password` asks for the new password at a terminal and doesn't show what you type. Without a terminal, it
reads the first line of standard input, so a script can pass it without the password appearing in any output:

```sh
printf '%s\n' "$NEW_PASSWORD" | docker exec -i kofra node /opt/kofra/server.mjs reset-password admin@example.com
```

Passwords need at least 12 characters.
