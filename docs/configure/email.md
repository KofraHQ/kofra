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
| Announcement | The announcement's audience | An admin chooses **Also send it by email** when creating it, or **Email** on a live announcement |

An announcement is emailed once, straight away, to the people who would see it, except you and
anyone who turned **Email me store updates** off under **Account**. People who sign in with LDAP
and have no real email address are skipped. Messages about someone's own request are always sent.

Delivery failures are written to the server log; the store keeps working.
