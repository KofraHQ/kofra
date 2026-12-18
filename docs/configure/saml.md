# Single sign-on (SAML)

Kofra can sign people in through a **SAML 2.0** identity provider, such as Microsoft Entra ID, ADFS, Okta, Keycloak,
Shibboleth or PingFederate. A Kofra account is created the first time someone signs in. If your provider also offers
[OpenID Connect](/configure/sso), either works, and you can turn on both.

## Set it up

1. Set `KOFRA_PUBLIC_URL` to the address people use for the store. The provider only sends people back to it.
2. In your provider, add Kofra as an application (a *relying party trust* in ADFS, an *enterprise application* in
   Entra ID). Most providers can read Kofra's metadata from this address:

   ```
   https://apps.example.com/api/v1/auth/saml/metadata
   ```

   If yours can't, enter these by hand:

   | Field | Value |
   | --- | --- |
   | Entity ID (identifier, audience) | `https://apps.example.com/api/v1/auth/saml/metadata` |
   | Assertion consumer service (reply URL) | `https://apps.example.com/api/v1/auth/saml/acs`, HTTP-POST binding |
   | Name ID format | Email address, or unspecified |

3. Have the provider send the person's email address, and their display name and groups if you want them. Kofra
   looks for the common attribute names on its own (see [Attributes](#attributes)).
4. Copy the provider's single sign-on address (HTTP-Redirect binding) and its token-signing certificate, then add them
   to the [settings file](/configure/settings) and restart, or enter them under **Admin → Server → Single sign-on
   (SAML 2.0)**:

   ```ini
   KOFRA_PUBLIC_URL=https://apps.example.com
   KOFRA_SAML_ENTRY_POINT=https://adfs.example.com/adfs/ls/
   KOFRA_SAML_IDP_CERT=MIIC8DCCAdigAwIBAgIQ...
   KOFRA_SAML_IDP_ISSUER=http://adfs.example.com/adfs/services/trust
   KOFRA_SAML_LABEL=Example account
   ```

The certificate is the base64 text between `BEGIN CERTIFICATE` and `END CERTIFICATE`, on one line. While your
provider is replacing its certificate, list both, separated by a comma.

**Test provider** in the settings console checks the certificates, says how long the one that expires first has left,
and shows the metadata address to give your provider.

| Setting | Default | Notes |
| --- | --- | --- |
| `KOFRA_SAML_ENTRY_POINT` | — | The provider's sign-in address. Required |
| `KOFRA_SAML_IDP_CERT` | — | The provider's signing certificate. Required |
| `KOFRA_SAML_IDP_ISSUER` | — | The provider's entity ID. When set, answers from any other provider are refused |
| `KOFRA_SAML_ENTITY_ID` | the metadata address | This store's entity ID, if your provider already has another one for it |
| `KOFRA_SAML_LABEL` | `your company account` | Follows "Sign in with" on the button. With `Acme ADFS` it reads **Sign in with Acme ADFS** |
| `KOFRA_SAML_EMAIL_ATTRIBUTE` | — | The attribute that holds the email address, when it isn't one of the usual names |
| `KOFRA_SAML_NAME_ATTRIBUTE` | — | The attribute that holds the display name, when it isn't one of the usual names |
| `KOFRA_SAML_GROUPS_ATTRIBUTE` | `groups` | The attribute that lists a person's groups |
| `KOFRA_SAML_ADMIN_GROUP` | — | Members get the admin role |
| `KOFRA_SAML_PUBLISHER_GROUP` | — | Members get the publisher role |
| `KOFRA_SAML_ALLOWED_DOMAINS` | — | Comma-separated, such as `example.com,example.org`. Empty allows any email the provider vouches for |

## Attributes

When the email and name settings are empty, Kofra tries these names in order:

- **Email:** `email`, `mail`, `emailAddress`, `urn:oid:0.9.2342.19200300.100.1.3`, the Microsoft `emailaddress` and
  `upn` claims, then the name ID if it's an email address.
- **Name:** `displayName`, `name`, `cn`, `urn:oid:2.16.840.1.113730.3.1.241`, and the Microsoft `displayname` and
  `name` claims.
- **Groups:** the groups attribute, then the Microsoft `groups` and `role` claims and `memberOf`.

For Entra ID, add a **groups** claim to the application if you want roles from groups. Entra sends group IDs, so put the
group's object ID in `KOFRA_SAML_ADMIN_GROUP`. For ADFS, add a claim rule that sends the email address, and one that
sends group names as **Group**.

## What people see

The sign-in page leads with **Sign in with** your provider. If OpenID Connect is set up too, its button comes first and
SAML's is below it. A link opens the local-account form, so admins created in Kofra can still get in.

Single sign-on makes sign-in required for everyone, so every download and install is tied to a person.

## Accounts and roles

These work the same way as for [OpenID Connect](/configure/sso#accounts-and-roles):

- A person who already has a Kofra account with the same email is linked to it and keeps their role and history.
- Without group settings, new people start as members. With them, the role follows the groups at each sign-in.
- The part of the email before the `@` (or of the name ID) becomes the person's user name.
- People who sign in this way have no Kofra password.

## How it's kept safe

- Every answer must carry a valid signature from a listed certificate, on the response or the assertion. Unsigned
  answers are refused.
- The issuer, audience, time window and the request it answers are checked, and each answer works only once.
- Sign-in starts on the store: an encrypted cookie ties the answer to the browser that asked for it, so nobody can sign
  you in to their own account from another site.
- After sign-in, Kofra only follows addresses on your own store.
- Sign-ins, and failed attempts with their reason, are recorded in the [audit log](/admin/audit).

## Troubleshooting

The sign-in page shows a short message when something goes wrong, the server log has the detail, and the audit log
shows the reason for each failed attempt.

| Message | Likely cause |
| --- | --- |
| That sign-in took too long | More than 10 minutes passed, or the browser dropped the store's cookie. The store must be served over HTTPS |
| Couldn't sign you in | A certificate that doesn't match, a wrong entity ID or issuer, or a clock that's far out |
| The sign-in provider didn't send an email address | Add an email claim, or set `KOFRA_SAML_EMAIL_ATTRIBUTE` |
| That email domain isn't allowed | `KOFRA_SAML_ALLOWED_DOMAINS` doesn't list it |
| This account is disabled | An admin turned the account off under **People** |

Kofra starts sign-in from the store, so a tile in the provider's app portal (IdP-initiated sign-in) shows *That sign-in
took too long*. Point the tile at `https://apps.example.com/api/v1/auth/saml/start` instead.
