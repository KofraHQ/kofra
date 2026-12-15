# HTTPS and reverse proxies

Run Kofra behind your usual reverse proxy for HTTPS, then:

1. set `KOFRA_PUBLIC_URL` to the public address, e.g. `https://apps.example.com`;
2. forward the `Host` header (or `X-Forwarded-Host`) and `X-Forwarded-Proto`;
3. allow request bodies as large as your biggest installer.

Kofra checks that changes made with a browser session come from its own address, which is why
the forwarded host and `KOFRA_PUBLIC_URL` matter.

Kofra believes the forwarded headers only from proxies it trusts: by default ones on the same machine or a
private network (`KOFRA_TRUST_PROXY=loopback,linklocal,uniquelocal`). If your proxy reaches Kofra from a
public address, set `KOFRA_TRUST_PROXY` to that address (or `all` if Kofra can only be reached through it).
Otherwise anyone could claim any address and get around the sign-in limits.

## nginx

```nginx
server {
  listen 443 ssl http2;
  server_name apps.example.com;
  ssl_certificate     /etc/ssl/apps.example.com.crt;
  ssl_certificate_key /etc/ssl/apps.example.com.key;

  client_max_body_size 4g;          # largest upload
  proxy_request_buffering off;      # stream uploads straight to Kofra

  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  }

  # Live telemetry uses server-sent events; don't buffer them.
  location ~ ^/api/v1/apps/[^/]+/telemetry/live$ {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
    proxy_buffering off;
    proxy_read_timeout 1h;
  }
}
```

## Under a path (https://example.com/store)

If you can't give the store its own subdomain, serve it under a path on a site that already has
HTTPS. Set one of these, then restart Kofra:

```
KOFRA_PUBLIC_URL=https://example.com/store
# or, equivalently
KOFRA_BASE_PATH=/store
```

Kofra then prefixes every link, redirect, cookie and download address with `/store`. It accepts
requests with or without the prefix, so either proxy style works. The certificate stays the one
your site already has.

```nginx
# keep the prefix (simplest)
location /store/ {
  proxy_pass http://127.0.0.1:8080;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-Proto $scheme;
  client_max_body_size 2g;
  proxy_buffering off;
  proxy_read_timeout 1h;
}

# or strip the prefix: note the trailing slash on proxy_pass
location /store/ {
  proxy_pass http://127.0.0.1:8080/;
  # same headers as above
}
```

Notes: the base path can't begin with a name Kofra uses (`/api`, `/apps`, `/admin`, `/assets` and
similar). Browsers need import-map support (Chrome 89, Safari 16.4, Firefox 108 or newer). Kofra
Desktop and the VS Code extension keep the path when you give them `https://example.com/store`.
Apps that call the telemetry or API endpoints must use the address with `/store` in it.

## Caddy

Caddy gets a certificate for you and streams responses by default:

```
apps.example.com {
  reverse_proxy 127.0.0.1:8080
}
```

## IIS

Use Application Request Routing and URL Rewrite to proxy to `http://localhost:8080`. Raise
`maxAllowedContentLength` in `requestFiltering` for large installers, and turn off response
buffering for `/api/v1/apps/*/telemetry/live`.

## Telemetry from outside your network

Apps send telemetry to `/ingest/v1/events`. If the apps run outside your network (for example
on field laptops), expose only that path publicly and keep the rest of the store internal:

```nginx
location = /ingest/v1/events { proxy_pass http://127.0.0.1:8080; }
```
