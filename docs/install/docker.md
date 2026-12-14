# Docker

The image `ghcr.io/vineetjk/kofra` is built for `linux/amd64` and `linux/arm64` on every
release. Data lives in `/var/lib/kofra`; mount a volume there.

## docker run

```bash
docker run -d --name kofra -p 8080:8080 \
  -v kofra-data:/var/lib/kofra \
  -e KOFRA_PUBLIC_URL=https://apps.example.com \
  --restart unless-stopped ghcr.io/vineetjk/kofra:latest

docker logs kofra     # shows the setup link
```

Any [setting](/configure/settings) can be passed with `-e`. Pin a version tag such as
`ghcr.io/vineetjk/kofra:0.1.0` in production so upgrades happen when you choose.

## Docker Compose

The repository has a Compose file with an optional PostgreSQL service:

```bash
git clone https://github.com/vineetjk/kofra && cd kofra
cp deploy/compose/.env.example deploy/compose/.env    # edit the values
docker compose -f deploy/compose/docker-compose.yml up -d

# or with a separate PostgreSQL container
docker compose -f deploy/compose/docker-compose.yml --profile postgres up -d
```

## Kubernetes

Run one replica with a persistent volume on `/var/lib/kofra` (the built-in database is
single-writer). For more than one replica, use an [external PostgreSQL](/configure/database)
and shared storage for `KOFRA_FILES_DIR`. Use `GET /healthz` for liveness and readiness
probes.

```yaml
livenessProbe:
  httpGet: { path: /healthz, port: 8080 }
readinessProbe:
  httpGet: { path: /healthz, port: 8080 }
```
