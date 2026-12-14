# First-run setup

A new store has no accounts. The first person to open the **setup link** claims it, so the link
contains a one-time **setup token**.

| Install | Where the setup link is |
| --- | --- |
| `.deb` | Printed by `apt`, in `journalctl -u kofra`, and in `/var/lib/kofra/setup-link.txt` |
| `.msi` | `C:\ProgramData\Kofra\data\setup-link.txt` and the service log |
| Docker | `docker logs kofra` |
| Source | The terminal, and `<data dir>/setup-link.txt` |

The token is `KOFRA_SETUP_TOKEN` in the settings file. If you don't set one, Kofra makes a
random one. Opening `/setup` without the token asks for it.

## The wizard

![The setup wizard, with a live preview of the store](../images/setup.png){.shot}

1. **Store.** The store's name (shown in the sidebar and on the sign-in page), an optional
   description, and a short name.
2. **Appearance.** Brand colour, light, dark or system mode, and corner style. The preview on
   the right shows your store as you change it, and Kofra warns you if text on the brand colour
   would be hard to read.
3. **Admin account.** Your name, work email and a password of at least 12 characters.
4. **AI assistant (optional).** The address and model of an OpenAI-compatible endpoint, and an
   API key if it needs one. Choose **Skip for now** to leave it off. See
   [AI assistant](/configure/ai).

When you finish, you're signed in as the admin and the setup link stops working.

Everything can be changed later under **Admin → Settings**.

## Next

- [Add people and set roles](/admin/people), or [connect LDAP](/configure/ldap).
- [Set the review policy](/admin/review).
- [Publish the first app](/publish/).
