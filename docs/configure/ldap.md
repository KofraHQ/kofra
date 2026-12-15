# LDAP and Active Directory

Kofra signs people in against your directory in one of two ways, set with `KOFRA_LDAP_MODE`:

- **`search`** (the default): Kofra connects with a service account (or anonymously), finds the
  person, then checks their password by binding as them.
- **`direct`**: Kofra binds as the person straight away, with the name they typed and their
  password, then reads their entry on that same connection. No service account, and no directory
  password stored anywhere. This suits Active Directory, which usually refuses anonymous searches.

A Kofra account is created the first time someone signs in. Set `KOFRA_LDAP_URL` to turn it on,
then restart. You can also set everything in **Admin → Server → Directory sign-in**, where
**Test directory** checks the settings before you save them.

## Active Directory without a service account

The smallest working setup:

```ini
KOFRA_LDAP_URL=ldap://dc.corp.example.com:389
KOFRA_LDAP_MODE=direct
KOFRA_LDAP_BIND_TEMPLATE={{username}}@corp.example.com
```

People can then type `jdoe`, `jdoe@corp.example.com` or `CORP\jdoe`: all three sign in the
same person. Kofra binds as `jdoe@corp.example.com` with their password, then looks them up with
`(|(userPrincipalName={{upn}})(sAMAccountName={{username}})(mail={{upn}}))` under the domain's
own naming context, which it reads from the directory (so `KOFRA_LDAP_BASE_DN` can stay empty).

In the settings console, **Active Directory preset** fills these in for you: it asks for your
email domain and sets the mode, the sign-in name format (`{{upn}}`), the user filter and the
default domain, and empties the search base.

The sign-in name format (`KOFRA_LDAP_BIND_TEMPLATE`) can use:

| Placeholder | Becomes | From `jdoe`, `jdoe@corp.example.com` or `CORP\jdoe` |
| --- | --- | --- |
| `{{username}}` | The bare name, without `@domain` or `DOMAIN\` | `jdoe` |
| `{{upn}}` | The name at the typed domain, else `KOFRA_LDAP_DEFAULT_DOMAIN` | `jdoe@corp.example.com` |

Common formats:

- `{{upn}}` with `KOFRA_LDAP_DEFAULT_DOMAIN=corp.example.com`: people may also type another
  domain of the forest, such as `jdoe@emea.corp.example.com`.
- `{{username}}@corp.example.com`: the domain is fixed. Kofra uses it as the default domain too.
- `CORP\{{username}}`: the pre-Windows 2000 name.
- `uid={{username}},ou=people,dc=example,dc=com`: a DN, for OpenLDAP and others. Values put into a
  DN are escaped (RFC 4514), and values put into a filter are escaped (RFC 4515).

The person's email comes from `mail`, else their `userPrincipalName`, else the name they signed
in with. If someone with that email already has a Kofra account (for example a local account
an admin made), that account is used and keeps its role, unless the group settings below say
otherwise.

### Several domains: the Global Catalog

A domain controller only holds its own domain. If people come from several domains of a forest,
point Kofra at a Global Catalog, which can find anyone in the forest:

```ini
KOFRA_LDAP_URL=ldap://gc.corp.example.com:3268    # or ldaps://gc.corp.example.com:3269
```

If the search base is in a domain the server doesn't hold, the directory answers with a
*referral* and Kofra explains it, for example: *The search base "OU=Staff,DC=emea,DC=corp,DC=example,DC=com"
is on another server or domain; this server holds DC=corp,DC=example,DC=com. Set Base DN to one
of those or leave it empty.*

## Active Directory with a service account

```ini
KOFRA_LDAP_URL=ldaps://dc01.example.com:636
KOFRA_LDAP_BIND_DN=CN=svc-kofra,OU=Service Accounts,DC=example,DC=com
KOFRA_LDAP_BIND_PASSWORD=change-me
KOFRA_LDAP_BASE_DN=DC=example,DC=com
KOFRA_LDAP_USER_FILTER=(|(sAMAccountName={{username}})(userPrincipalName={{username}})(mail={{username}}))
KOFRA_LDAP_ADMIN_GROUP=CN=Kofra Admins,OU=Groups,DC=example,DC=com
KOFRA_LDAP_PUBLISHER_GROUP=CN=Kofra Publishers,OU=Groups,DC=example,DC=com
KOFRA_LDAP_LABEL=Example account
```

## OpenLDAP

```ini
KOFRA_LDAP_URL=ldap://ldap.example.com:389
KOFRA_LDAP_BIND_DN=cn=kofra,dc=example,dc=com
KOFRA_LDAP_BIND_PASSWORD=change-me
KOFRA_LDAP_BASE_DN=ou=people,dc=example,dc=com
KOFRA_LDAP_USER_FILTER=(|(uid={{username}})(mail={{username}}))
KOFRA_LDAP_ADMIN_GROUP=cn=kofra-admins,ou=groups,dc=example,dc=com
KOFRA_LDAP_PUBLISHER_GROUP=cn=kofra-publishers,ou=groups,dc=example,dc=com
```

## Settings

| Setting | Default | Meaning |
| --- | --- | --- |
| `KOFRA_LDAP_URL` | — | `ldaps://host:636` (recommended), `ldap://host:389`, or a Global Catalog on `3268` / `3269` |
| `KOFRA_LDAP_MODE` | `search` | `search` (service account or anonymous search, then bind) or `direct` (bind as the person) |
| `KOFRA_LDAP_BIND_TEMPLATE` | — | `direct` only, and needed there: how a typed name becomes a bind name, with `{{username}}` and `{{upn}}` |
| `KOFRA_LDAP_DEFAULT_DOMAIN` | — | Domain for `{{upn}}` when someone types a bare name |
| `KOFRA_LDAP_BIND_DN` | — | `search` only: service account used to look people up. Leave empty for anonymous search |
| `KOFRA_LDAP_BIND_PASSWORD` | — | Its password |
| `KOFRA_LDAP_BASE_DN` | the directory's default | Where to search for people. Empty: the server's `defaultNamingContext` (or its only naming context) |
| `KOFRA_LDAP_USER_FILTER` | `search`: `(\|(uid={{username}})(sAMAccountName={{username}})(mail={{username}}))`<br>`direct`: `(\|(userPrincipalName={{upn}})(sAMAccountName={{username}})(mail={{upn}}))` | Finds the person's entry. In `search` mode `{{username}}` is exactly what was typed; in `direct` mode it is the bare name. Both are escaped |
| `KOFRA_LDAP_EMAIL_ATTRIBUTE` | `mail` | Attribute holding the email address |
| `KOFRA_LDAP_NAME_ATTRIBUTE` | `displayName` | Attribute holding the display name |
| `KOFRA_LDAP_ADMIN_GROUP` | — | DN of a group whose members become admins |
| `KOFRA_LDAP_PUBLISHER_GROUP` | — | DN of a group whose members become publishers |
| `KOFRA_LDAP_LABEL` | `Company account` | Wording on the sign-in page |
| `KOFRA_LDAP_STARTTLS` | `false` | Upgrade an `ldap://` connection with StartTLS before any password is sent |
| `KOFRA_LDAP_CA_FILE` | — | PEM file with your company CA, trusted for `ldaps://` and StartTLS |
| `KOFRA_LDAP_TLS_VERIFY` | `true` | Set `false` only to test with self-signed certificates |

## Groups and roles

Kofra reads group membership from `memberOf` (Active Directory, and OpenLDAP with the memberof
overlay). For a configured group that isn't listed there, it asks Active Directory whether the
person is in it through nested groups (the `LDAP_MATCHING_RULE_IN_CHAIN` rule), then checks the
group entry's `member`, `uniqueMember` or `memberUid`. In `direct` mode these checks run as the
person, so they must be allowed to read the groups (in Active Directory they are by default).

- **If either group setting is set**, roles follow the directory at every sign-in. Moving
  someone between groups changes their role the next time they sign in.
- **If neither is set**, directory users start as members, and admins set roles on the
  **People** page.

## Sign-in is required for everyone

Once a directory is connected, the store always requires sign-in, whatever the "Require sign-in" setting says. The sign-in page leads with **Sign in with** your directory's name (set it with `KOFRA_LDAP_LABEL`). That way every download and install is linked to a person, and the Insights pages can show who uses what. Anonymous browsing and downloads are switched off.

## Local accounts still work

The admin created during setup, and anyone added on the People page, signs in with their Kofra
password even when LDAP is on. Keep one as a break-glass account in case the directory is
unreachable. Kofra tries the local password first, then the directory.

## Certificates

Passwords are sent to the directory, so encrypt the connection: use `ldaps://` (port 636, or
3269 for a Global Catalog), or `ldap://` with `KOFRA_LDAP_STARTTLS=true`.

If the directory's certificate comes from your own certificate authority, give Kofra the CA:

```ini
KOFRA_LDAP_CA_FILE=/etc/kofra/company-ca.pem
```

(Adding the CA to the server's trust store, or `NODE_EXTRA_CA_CERTS`, works too.)

## Testing

In **Admin → Server → Directory sign-in**, **Test directory** connects and reports what the
directory holds (its naming contexts) and whether the search base is among them. Enter a **Test
username** and **Test password** to try a real sign-in: it shows the email, name and groups Kofra
would read and the role the person would get, without creating an account. The test password is
used once; it isn't saved or logged.

From the Kofra server, `ldapsearch` checks the same things by hand:

```bash
ldapsearch -H ldaps://dc01.example.com -D "CN=svc-kofra,OU=Service Accounts,DC=example,DC=com" -W \
  -b "DC=example,DC=com" "(sAMAccountName=jdoe)" mail displayName memberOf
```

For direct mode, bind as yourself instead: `ldapsearch -H ldap://dc.corp.example.com -ZZ -D "jdoe@corp.example.com" -W -b "" -s base defaultNamingContext namingContexts`.

## When sign-in fails

People see *Wrong username or password*, except when Active Directory says the account is locked
or its password or the account has expired: then they are told so, as they can't fix it by
retyping. The server log has the real reason, as `Directory sign-in failed` with Active
Directory's code:

| Code | Meaning |
| --- | --- |
| `52e` | Wrong password |
| `525` | No such user |
| `530` / `531` | Not allowed to sign in at this time / from this workstation |
| `532` / `773` | Password expired / must be changed |
| `533` | Account disabled |
| `701` | Account expired |
| `775` | Account locked |

Passwords are never logged. Ten failed attempts in 15 minutes from one address for one name, or
fifty for one name from anywhere, pause sign-in for that name for a while. Each directory request
gives up after 8 seconds.
