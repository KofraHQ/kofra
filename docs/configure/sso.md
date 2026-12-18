# Single sign-on (OpenID Connect)

Kofra can sign people in through your identity provider with **OpenID Connect**. It works with Microsoft Entra ID, Google Workspace, Okta, Keycloak, Authentik and anything else that publishes a `/.well-known/openid-configuration` page. A Kofra account is created the first time someone signs in.

If your provider only offers SAML, see [Single sign-on (SAML)](/configure/saml). You can turn on both.

## Set it up

1. In your provider, register a **web application** (a confidential client). Use this redirect URI, with your own address:

   ```
   https://apps.example.com/api/v1/auth/oidc/callback
   ```

2. Copy the client ID, a client secret and the issuer address, then add them to the [settings file](/configure/settings) and restart:

   ```ini
   KOFRA_PUBLIC_URL=https://apps.example.com
   KOFRA_OIDC_ISSUER=https://login.microsoftonline.com/<tenant-id>/v2.0
   KOFRA_OIDC_CLIENT_ID=00000000-0000-0000-0000-000000000000
   KOFRA_OIDC_CLIENT_SECRET=change-me
   KOFRA_OIDC_LABEL=Example account
   ```

`KOFRA_PUBLIC_URL` is required: the provider only sends people back to an address you registered.

| Setting | Default | Notes |
| --- | --- | --- |
| `KOFRA_OIDC_ISSUER` | — | The provider's address. Kofra adds `/.well-known/openid-configuration` |
| `KOFRA_OIDC_CLIENT_ID` | — | |
| `KOFRA_OIDC_CLIENT_SECRET` | — | |
| `KOFRA_OIDC_LABEL` | `Single sign-on` | Shown on the button: **Sign in with Example account** |
| `KOFRA_OIDC_SCOPES` | `openid email profile` | Add `groups` if your provider needs it to send group claims |
| `KOFRA_OIDC_GROUPS_CLAIM` | `groups` | The claim that lists a person's groups |
| `KOFRA_OIDC_ADMIN_GROUP` | — | Members get the admin role |
| `KOFRA_OIDC_PUBLISHER_GROUP` | — | Members get the publisher role |
| `KOFRA_OIDC_ALLOWED_DOMAINS` | — | Comma-separated, such as `example.com,example.org`. Empty allows any email the provider vouches for |

## Common providers

| Provider | Issuer |
| --- | --- |
| Microsoft Entra ID | `https://login.microsoftonline.com/<tenant-id>/v2.0` |
| Google | `https://accounts.google.com` |
| Okta | `https://<your-domain>.okta.com` |
| Keycloak | `https://<host>/realms/<realm>` |

For Entra ID, add the **groups** claim under **Token configuration** if you want roles from groups. Entra sends group IDs, so put the group's object ID in `KOFRA_OIDC_ADMIN_GROUP`.

## What people see

The sign-in page leads with **Sign in with** your provider. A link below it opens the local-account form, so admins created in Kofra can still get in. If [LDAP](/configure/ldap) is on too, both appear.

Like a connected directory, single sign-on makes sign-in required for everyone, so every download and install is tied to a person.

## Accounts and roles

- A person who already has a Kofra account with the same email is linked to it and keeps their role and history. Kofra only does this when the provider says the email is verified.
- Without group settings, new people start as members and an admin changes roles under **People**.
- With group settings, the role follows the groups each time they sign in. A person an admin approved for [developer access](/admin/people) stays a publisher.
- People who sign in this way have no Kofra password, so **Forgot your password?** and **Change password** don't apply to them.

## How it's kept safe

- The sign-in uses the authorization code flow with PKCE. The state and nonce travel in a short-lived encrypted cookie, and nothing is kept on the server.
- The ID token's signature, issuer, audience, expiry and nonce are all checked before anyone is signed in.
- After sign-in, Kofra only follows addresses on your own store.

## Kofra Desktop

Kofra Desktop signs in through the same page. The app window is allowed to visit your provider's pages while you sign in, then returns to the store.

## Troubleshooting

The sign-in page shows a short message when something goes wrong, and the server log has the detail.

| Message | Likely cause |
| --- | --- |
| The sign-in provider can't be reached | The issuer address is wrong, or the server can't reach it |
| Couldn't sign you in | A wrong client ID or secret, a redirect URI that doesn't match exactly, or a clock that's far out |
| That email domain isn't allowed | `KOFRA_OIDC_ALLOWED_DOMAINS` doesn't list it |
| Your email address isn't verified | The provider says the email isn't verified |

Sign-ins and failed attempts, with the reason, are also recorded in the [audit log](/admin/audit).
