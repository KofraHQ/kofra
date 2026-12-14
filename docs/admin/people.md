# People and roles

**Admin → People** lists everyone who can sign in, with their role, how they sign in, when they
were last active, and whether their access is active.

## Roles

| Role | Can |
| --- | --- |
| **Member** | Browse, download, rate, review and like apps |
| **Publisher** | Everything a member can, plus create apps, upload releases, screenshots and icons, use API tokens, use AI writing help, and see their own apps' Insights |
| **Admin** | Everything, plus review releases, feature apps, post announcements, manage every app, manage people, change settings and see store-wide statistics. Admins' own releases skip review |

## Adding people

**Add person** creates a local account with a name, an email, a temporary password (one is
suggested for you) and a role. Share the password with them securely. There's no
change-password page yet: to set a new password, use `kofra reset-password <email>` on the
server, or `PATCH /api/v1/users/:id` with a `password` from the [API](/reference/api).

With [LDAP or Active Directory](/configure/ldap), you don't need to add anyone: accounts are
created the first time people sign in.

## Changing roles

Choose a new role in the person's row; it applies at once. With LDAP group settings, roles
follow the directory and are updated at every sign-in, so change group membership instead.

You can't change your own role, and the store always keeps at least one admin.

## Removing access

**Remove access** disables the account: the person is signed out everywhere, can't sign in,
and their API tokens stop working. Their apps, releases and reviews stay. **Restore** turns
access back on.
