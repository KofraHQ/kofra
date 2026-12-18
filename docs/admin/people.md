# People and roles

**Admin → People** lists everyone who can sign in, with their role, how they sign in, when they
were last active, and whether their access is active.

## Roles

| Role | Can |
| --- | --- |
| **Member** | Browse, download, rate, review and like apps |
| **Publisher** | Everything a member can, plus create apps, upload releases, screenshots and icons, use API tokens, use AI writing help, and see their own apps' Insights |
| **Admin** | Everything, plus review releases, define roles and approval flows, feature apps, post announcements, manage every app, manage people, change settings and see store-wide statistics. Admins' own releases skip review |

## Custom roles

The three roles above are each person's **access**. On top of it, admins can create **custom roles** in **Admin →
Roles**: a name, what it's for, and a set of responsibilities. Give a role to people from the role's card, or from
**Roles** in their row on the People page. Someone can hold several roles.

| Responsibility | Lets them |
| --- | --- |
| **Review releases** | Approve or send back releases waiting for the store's reviewers, and see every waiting release |
| **Withdraw releases** | Withdraw published releases |
| **Manage every app** | Change any app's listing, releases, screenshots and visibility, feature apps and remove reviews, and see every app, even ones limited to teams |
| **See every app's insights** | Open any app's Insights page and the store-wide statistics |
| **Manage people** | Add people and change members and publishers. They can't make admins, change admins or give roles |
| **Manage teams** | Create teams and change who's in them |
| **Review developer requests** | Approve or send back requests to become a publisher |
| **Review access requests** | Decide requests for access to any app |
| **Post announcements** | Write, publish and email announcements |
| **See the audit log** | Read and export the [audit log](./audit) of sign-ins and changes |

A role with no responsibilities is useful as an approval group: name it in a step of an
[approval flow](./review#approval-flows), such as *IT approvers* or *Security*.

People see the pages their responsibilities open under **Responsibilities** in the sidebar. Settings, server settings,
roles and approval flows always stay with admins, so nobody can give themselves more. API tokens never carry a role's
responsibilities. Creating, changing, deleting and giving roles is recorded in the audit log.

Starting points are offered when there are no roles yet: *IT approvers*, *Release managers*, *Catalogue editors* and
*People managers*.

## Developer access

Everyone starts as a **member**. Someone who wants to publish opens **Become a publisher**, answers
the application questions (by default: the app's name, what it does and who it's for, the team
that owns it, where it runs, a link to the source code and a support contact), and applies. Admins
choose the questions under [Settings → Developer application](./settings#developer-application). Admins see it under **Admin →
Developer requests** (with a count in the sidebar) and either **Approve** it, which makes the
person a publisher straight away, or **Send back** with a note explaining why. Applicants see the
outcome on the same page, and by email if [email](/configure/email) is set up. People can withdraw
an open application, and apply again after one is sent back.

With LDAP group settings, an approved publisher keeps publisher access even when they aren't in
your directory's publisher group.

## Profiles

Usernames and emails come from the account and can't be changed in the store:

| How someone signs in | Username | Email |
| --- | --- | --- |
| Directory (Active Directory or LDAP) | Their directory account ID (`sAMAccountName`, or `uid` on other directories), set again at every sign-in | From the directory |
| Single sign-on | The part before the @ of the name the provider signs them in with (`preferred_username`, or the email) | From the provider |
| Store account (email and password) | The part before the @ of their email, with a number added if someone already has it | The address they sign in with |

A directory or single sign-on account always gets its company name: if a store account already
had that username, the store account moves to a numbered one.

The first time someone signs in, Kofra asks only for their full name and their team. People can
change those two later on **Account**, where the username and email are shown locked. Admins see
the username, email and team on **People**, on developer requests and on access requests.

The team on a profile describes where someone works. It doesn't give access to anything; access
to team-only apps still comes from [Teams](./teams).

## Adding people

**Add person** creates a local account with a name, an email, a temporary password (one is
suggested for you) and a role. Share the password with them securely. People can change it themselves
under **Account → Password**. If someone forgets it, they can use **Forgot your password?** on the sign-in
page when [email is set up](/configure/email#password-reset). Without email, set a new one with
`kofra reset-password <email>` on the server (it asks for the new password), or `PATCH /api/v1/users/:id` with a `password` from the
[API](/reference/api).

With [LDAP or Active Directory](/configure/ldap), you don't need to add anyone: accounts are
created the first time people sign in.

## Changing access

Choose a new access level in the person's row; it applies at once. With LDAP group settings, roles
follow the directory and are updated at every sign-in, so change group membership instead.

You can't change your own role, and the store always keeps at least one admin.

## Removing access

**Remove access** disables the account: the person is signed out everywhere, can't sign in,
and their API tokens stop working. Their apps, releases and reviews stay. **Restore** turns
access back on.
