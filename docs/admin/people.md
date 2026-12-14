# People and roles

**Admin → People** lists everyone who can sign in, with their role, how they sign in, when they
were last active, and whether their access is active.

## Roles

| Role | Can |
| --- | --- |
| **Member** | Browse, download, rate, review and like apps |
| **Publisher** | Everything a member can, plus create apps, upload releases, screenshots and icons, use API tokens, use AI writing help, and see their own apps' Insights |
| **Admin** | Everything, plus review releases, feature apps, post announcements, manage every app, manage people, change settings and see store-wide statistics. Admins' own releases skip review |

## Developer access

Everyone starts as a **member**. Someone who wants to publish opens **Become a publisher**, writes
a few sentences about what they want to publish, and applies. Admins see it under **Admin →
Developer requests** (with a count in the sidebar) and either **Approve** it, which makes the
person a publisher straight away, or **Send back** with a note explaining why. Applicants see the
outcome on the same page, and by email if [email](/configure/email) is set up. People can withdraw
an open application, and apply again after one is sent back.

With LDAP group settings, an approved publisher keeps publisher access even when they aren't in
your directory's publisher group.

## Adding people

**Add person** creates a local account with a name, an email, a temporary password (one is
suggested for you) and a role. Share the password with them securely. People can change it themselves
under **Account → Password**. If someone forgets it, they can use **Forgot your password?** on the sign-in
page when [email is set up](/configure/email#password-reset). Without email, set a new one with
`kofra reset-password <email>` on the server, or `PATCH /api/v1/users/:id` with a `password` from the
[API](/reference/api).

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
