# HTTPS and reverse proxies

Run Kofra behind your usual reverse proxy for HTTPS, then:

1. set `KOFRA_PUBLIC_URL` to the public address, e.g. `https://apps.example.com`;
2. forward the `Host` header (or `X-Forwarded-Host`) and `X-Forwarded-Proto`;
3. allow request bodies as large as your biggest installer.

Kofra checks that changes made with a browser session come from its own address, which is why
the forwarded host and `KOFRA_PUBLIC_URL` matter.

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
