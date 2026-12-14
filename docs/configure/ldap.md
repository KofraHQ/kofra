# LDAP and Active Directory

Kofra signs people in against your directory with **search-then-bind**: it connects with a
service account, finds the user, then checks their password by binding as them. A Kofra account
is created the first time someone signs in. Set `KOFRA_LDAP_URL` to turn it on, then restart.

## Active Directory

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
| `KOFRA_LDAP_URL` | — | `ldaps://host:636` (recommended) or `ldap://host:389` |
| `KOFRA_LDAP_BIND_DN` | — | Service account used to look people up. Leave empty for anonymous search |
| `KOFRA_LDAP_BIND_PASSWORD` | — | Its password |
| `KOFRA_LDAP_BASE_DN` | — | Where to search for people |
| `KOFRA_LDAP_USER_FILTER` | `(\|(uid={{username}})(sAMAccountName={{username}})(mail={{username}}))` | `{{username}}` is what the person types, escaped safely |
| `KOFRA_LDAP_EMAIL_ATTRIBUTE` | `mail` | Attribute holding the email address |
| `KOFRA_LDAP_NAME_ATTRIBUTE` | `displayName` | Attribute holding the display name |
| `KOFRA_LDAP_ADMIN_GROUP` | — | DN of a group whose members become admins |
| `KOFRA_LDAP_PUBLISHER_GROUP` | — | DN of a group whose members become publishers |
| `KOFRA_LDAP_LABEL` | `Company account` | Wording on the sign-in page |
| `KOFRA_LDAP_TLS_VERIFY` | `true` | Set `false` only to test with self-signed certificates |

## Groups and roles

Kofra reads group membership from `memberOf` (Active Directory, and OpenLDAP with the memberof
overlay). If that attribute is missing, it checks the group entry's `member`, `uniqueMember` or
`memberUid`.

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

For `ldaps://` with an internal certificate authority, add the CA to the server's trust store,
or point Node.js at it:

```ini
NODE_EXTRA_CA_CERTS=/etc/ssl/certs/example-root-ca.pem
```

## Testing the filter

Check the service account and filter with `ldapsearch` from the Kofra server:

```bash
ldapsearch -H ldaps://dc01.example.com -D "CN=svc-kofra,OU=Service Accounts,DC=example,DC=com" -W \
  -b "DC=example,DC=com" "(sAMAccountName=jdoe)" mail displayName memberOf
```

Failed sign-ins are logged as `LDAP sign-in failed` with the reason. Ten failed attempts in 15
minutes from one person lock sign-in for a while.
