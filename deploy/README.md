# Deployment

The decided host is **one VPS running Docker Compose** (see
`docs/DECISIONS.md` §3). This directory is everything needed to stand it up.

```
deploy/
├── docker-compose.yml            caddy + api + web + postgres (+ migrate tools profile)
├── Caddyfile                     TLS, /api/* -> api:8787, /* -> web:8080
├── web.Caddyfile                 static file server inside the web image
├── api.Dockerfile                Bun image for apps/api
├── web.Dockerfile                Bun build -> Caddy static image for apps/web
├── api.Dockerfile.dockerignore   build-context pruning (BuildKit)
├── web.Dockerfile.dockerignore
├── .env.example                  every variable, no values
└── backup.sh                     pg_dump + prune + optional off-box copy
```

Nothing here contains a secret. `deploy/.env` is git-ignored; only
`.env.example` is tracked.

## What runs

| Service | Exposed | Notes |
|---|---|---|
| `caddy` | `80`, `443` | The only public surface. Automatic Let's Encrypt TLS. |
| `api` | internal `8787` | `apps/api` on Bun. `NODE_ENV=production`, so every secret is mandatory. |
| `web` | internal `8080` | Static `apps/web` build served by Caddy. |
| `postgres` | internal `5432` | `postgres:17-alpine`, named volume, no host port. |
| `migrate` | — | One-shot forward-only migrations, `tools` profile. |

Request path: browser → Caddy → `/api/*` (prefix stripped) → `api:8787`; everything
else → `web:8080`. The site is built with `VITE_API_BASE_URL=/api`, so API calls
are same-origin and there is no CORS preflight.

## First deploy

```bash
# 1. On a fresh Ubuntu LTS VPS (>= 4 GB RAM), install Docker Engine + compose plugin.
#    Point an A/AAAA record at the box and open 22, 80 and 443 only.

git clone <repo> /opt/h1bot && cd /opt/h1bot/deploy

cp .env.example .env
chmod 600 .env
# Fill every value. Generate secrets with: openssl rand -base64 48
$EDITOR .env

docker compose up -d --build
docker compose run --rm migrate        # apply migrations once
docker compose ps                      # all healthy
```

Then verify from outside the box:

```bash
curl -fsS https://<site>/api/downloads | head -c 200   # JSON, signed links
curl -fsSI https://<site>/                             # 200, served by web
```

## Redeploy

```bash
cd /opt/h1bot && git pull
cd deploy
docker compose up -d --build      # rebuilds api and web
docker compose run --rm migrate   # no-op when there is nothing pending
```

Migrations are forward-only and checksum-verified; a changed applied migration is
a hard error, not a re-run. The only rollback is restoring a dump (see below).

## Environment variables

All of these live in `deploy/.env` (copy of `.env.example`). "Read by" says which
process actually consumes the name; anything marked *not read yet* does nothing
today and is listed so it is provisioned, not assumed.

### Required secrets (the API refuses to boot in production without them)

| Variable | Read by | Purpose |
|---|---|---|
| `H1BOT_TOKEN_SECRET` | `apps/api/src/config.ts` | HMAC key for account access/session tokens. |
| `H1BOT_PAIRING_SECRET` | `apps/api/src/config.ts` | HMAC key for pairing-code hashes; codes are never stored in plaintext. |
| `H1BOT_WEBHOOK_SECRET` | `apps/api/src/config.ts` | Verifies provider webhook signatures (`POST /billing-webhook`). |
| `H1BOT_DOWNLOAD_SECRET` | `apps/api/src/config.ts` | Signs short-lived download URLs (`GET /downloads`). |
| `POSTGRES_PASSWORD` | compose | Database password. URL-safe characters only (it is interpolated into `DATABASE_URL`). |

### Payments — INR + Razorpay (`docs/DECISIONS.md` §2)

| Variable | Read by | Purpose |
|---|---|---|
| `H1BOT_PAYMENT_PROVIDER` | `apps/api/src/adapters/payment/index.ts` | Adapter id. **Only `fake` exists.** `razorpay` throws at boot until the adapter lands. |
| `H1BOT_CHECKOUT_BASE_URL` | `apps/api` | Origin of the hosted checkout/portal. |
| `H1BOT_CHECKOUT_TTL_SECONDS` | `apps/api` | Checkout lifetime (default `1800`). |
| `RAZORPAY_KEY_ID` | *not read yet* | Razorpay API key id. |
| `RAZORPAY_KEY_SECRET` | *not read yet* | Razorpay API key secret. |
| `RAZORPAY_WEBHOOK_SECRET` | *not read yet* | Razorpay webhook signing secret. Prefer wiring this to `H1BOT_WEBHOOK_SECRET` when the adapter lands, so there is one authority. |

> Do not set `H1BOT_PAYMENT_PROVIDER=razorpay` yet: `createPaymentProvider` throws
> `Unknown payment provider adapter: razorpay`. See `docs/DECISIONS.md` §2 for the
> gap and the shape of the missing adapter.

### Download hosting (A9 — the API signs, it never serves)

| Variable | Read by | Purpose |
|---|---|---|
| `H1BOT_DOWNLOAD_BASE_URL` | `apps/api` | Public origin that serves `/files/<name>`. |
| `H1BOT_DOWNLOAD_VERSION` | `apps/api` | Version reported on links and used in default file names. |
| `H1BOT_DOWNLOAD_URL_TTL_SECONDS` | `apps/api` | Link lifetime (default `900`). |
| `H1BOT_DOWNLOAD_WINDOWS_FILE` | `apps/api` | `.exe` file name under that origin. |
| `H1BOT_DOWNLOAD_MACOS_FILE` | `apps/api` | `.dmg` file name under that origin. |
| `H1BOT_DOWNLOAD_WINDOWS_SHA256` | `apps/api` | 64 hex chars, or empty to omit the digest. |
| `H1BOT_DOWNLOAD_MACOS_SHA256` | `apps/api` | Same, for macOS. |

### Tokens and proxies

| Variable | Read by | Purpose |
|---|---|---|
| `H1BOT_TRUSTED_PROXY_HOPS` | `apps/api` | **`1` here** — Caddy is the only proxy. `0` makes every request look like the proxy (one shared rate-limit bucket); a larger value lets a caller spoof `X-Forwarded-For`. |
| `H1BOT_ACCESS_TOKEN_TTL_SECONDS` | `apps/api` | Access token lifetime (default `3600`). |
| `H1BOT_SESSION_TTL_SECONDS` | `apps/api` | Session lifetime (default 30 days). |
| `H1BOT_PAIRING_CODE_TTL_SECONDS` | `apps/api` | Pairing code lifetime (default `600`). |

### Build-time and TLS

| Variable | Read by | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | `deploy/web.Dockerfile` (`ARG`) | Baked into the bundle; `/api` keeps calls same-origin. Not a runtime variable. |
| `H1BOT_SITE_ADDRESS` | `deploy/Caddyfile` | Site address(es) to serve and get certificates for. |
| `ACME_EMAIL` | `deploy/Caddyfile` | Let's Encrypt account email. |
| `DATABASE_URL` | `apps/api` | Built by compose from `POSTGRES_PASSWORD`; do not set by hand. |
| `HOST` / `PORT` | `apps/api` | Set by compose to `0.0.0.0:8787`. Leave alone. |

Variables the API does **not** read, despite existing elsewhere in the repo:
`H1BOT_LOCAL_*`, `H1BOT_DATA_DIR`, `H1BOT_DB_PATH`, `H1BOT_ALLOWED_ORIGINS` and the
`MODEL_NAME`/`BASE_URL`/`API_KEY` trio. Those belong to the *desktop* runtime
(`packages/runtime-server`), which runs on the user's machine, not on this host.
Nothing on the server ever handles a model API key.

## Backups and restore

```bash
cd /opt/h1bot/deploy
./backup.sh                                   # -> backups/h1bot-<utc>.dump
BACKUP_REMOTE=user@host:/srv/h1bot-backups ./backup.sh
```

Wire it to cron/systemd (see the header of `backup.sh`) and keep the destination
off this machine. A volume on the same disk is not a backup.

Restore is the only rollback path, because migrations are forward-only:

```bash
docker compose -f docker-compose.yml exec -T postgres \
  pg_restore -U h1bot -d h1bot --clean --if-exists < backups/<file>.dump
docker compose run --rm migrate    # confirm the schema is at the expected version
```

## Operating notes

- **Logs:** `docker compose logs -f caddy api`. The API prints its bind address and
  the payment provider name only; no secret reaches a log line.
- **Health:** the API has no `/health` route, so the compose healthcheck calls
  `GET /downloads` (cheap, unauthenticated, no database read). If you add a health
  route, change the check.
- **Rotating a secret:** update `deploy/.env`, then
  `docker compose up -d --no-deps api`. Rotating `H1BOT_TOKEN_SECRET` invalidates
  every access token (users sign in again); rotating `H1BOT_DOWNLOAD_SECRET`
  invalidates outstanding download links, which is intended.
- **TLS:** the certificate lives in the `caddy-data` volume. Back that volume up
  too, or expect a re-issue after a rebuild.
- **Firewall:** publish only `22`, `80`, `443`. `api`, `web` and `postgres` have no
  host ports by design.
- **Do not** run Compose with `--env-file .env.example`: it has no values and
  production refuses the empty secrets.

## Verified vs not verified

Ran on a Linux/amd64 Docker daemon (Docker Desktop) with a throwaway `.env`:

- `docker compose config` parses, and both images build.
  `deploy/web.Dockerfile` produces the real Vite output (294.57 kB JS, 33.84 kB
  CSS); `deploy/api.Dockerfile` installs only the API and its workspace deps.
- `docker compose up -d postgres api web` reaches `postgres` healthy and `api`
  healthy (`GET /downloads` → 200), and `docker compose run --rm migrate`
  applies `001_init.sql`, `002_account_profile_name.sql`, `003_pairing_codes.sql`.
- Routing through a Caddy container on the Compose network:
  `GET /` → 200 `text/html` (web), `GET /api/downloads` → 200 `application/json`
  (API, `/api` prefix stripped), `GET /assets/<hashed>.css` → 200 `text/css`,
  and `GET /downloads` → 404, which proves non-`/api` paths never reach the API.
- `caddy validate` passes for both Caddyfiles, and `caddy fmt --overwrite` has
  been applied.

Not verified: real certificate issuance (needs a public A/AAAA record and ports
80/443 reachable from the internet — the routing test used a plain-HTTP listener),
restore against a production-sized dump, and the off-box backup copy. Run the
first deploy on a scratch VPS before pointing DNS at it.
