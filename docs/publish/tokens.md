# API tokens

API tokens let scripts and CI publish as you without your password.

## Create one

**Account → API tokens**: name it after where it will be used (for example *GitHub Actions:
fleet-flasher*), choose how long it lasts (30 days, 90 days or 1 year) and choose **Create
token**. Copy it straight away: it's shown once.

Tokens look like `kfr_…`. Send them as a bearer token:

```http
Authorization: Bearer kfr_…
```

## What a token can do

- It acts as the person who created it, with the **publish** scope: create apps, upload
  releases, screenshots and icons for apps that person can manage.
- It can't sign in to the web store, change settings or manage people.
- If the person loses the publisher role or their account is disabled, their tokens stop
  working.

## Keeping tokens safe

- Create **one token per pipeline**, so you can revoke one without breaking the others.
- Store tokens as CI secrets, never in the repository.
- Kofra keeps only a hash of each token. If one leaks, revoke it on the **Account** page; it
  stops working immediately. The list shows when each token was last used.
