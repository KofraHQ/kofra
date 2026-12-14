# Email (SMTP)

Kofra can send email through your own mail server. It's optional: nothing is sent until an admin
saves the settings, and everything works without it.

## Set it up

**Admin → Settings → Email.** Enter the server, port and encryption (STARTTLS on 587, SSL/TLS on
465, or none for an internal relay), a username and password if the server needs them, and the
address to send as, for example `Acme Apps <apps@example.com>`. **Send me a test email** sends a
message to your own address with the values in the form, so you can check before saving. The
password is stored encrypted and never shown again; leaving it empty when you save keeps the
saved one. **Turn off** deletes the settings and the password.

Set `KOFRA_PUBLIC_URL` too, so the buttons in emails point at your store.

## What gets sent

| Email | To | When |
| --- | --- | --- |
| Developer access requested | Admins | Someone applies to publish |
| Developer access approved or sent back | The applicant | An admin decides, with the admin's note |
| Password reset link | The person who asked | They choose **Forgot your password?** on the sign-in page |
| Password changed | The account's owner | After a reset link is used |
| Announcement | The announcement's audience | An admin chooses **Also send it by email** when creating it, or **Email** on a live announcement |

An announcement is emailed once, straight away, to the people who would see it, except you and
anyone who turned **Email me store updates** off under **Account**. People who sign in with LDAP
and have no real email address are skipped. Messages about someone's own request are always sent.

## Password reset

When email is set up and `KOFRA_PUBLIC_URL` is set, the sign-in page shows **Forgot your password?**. The person enters their email and gets a link that works once and expires after an hour. Using it signs them out everywhere. The page gives the same answer whether or not the address has an account, so it can't be used to find out who does.

The link is built from `KOFRA_PUBLIC_URL` and never from the request, so a forged `Host` header can't redirect it. Without the public address or email, the link isn't shown. Accounts that sign in through [LDAP or Active Directory](/configure/ldap) keep their password in the directory, so they're not covered.

Delivery failures are written to the server log; the store keeps working.
