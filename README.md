# HealthOS: WhatsApp Medicine Finder

Customers send a medicine name on WhatsApp and get the nearest pharmacies with confirmed stock. They reserve with one tap, and the pharmacy confirms by WhatsApp. Pharmacies pay a subscription to appear in results (see [docs/BUSINESS.md](docs/BUSINESS.md) and [docs/PHARMACY_ONBOARDING.md](docs/PHARMACY_ONBOARDING.md)).

## Architecture

Fastify modular monolith. All state goes through the async `Repository` interface (`src/modules/core/repository.ts`):

- `PostgresRepository` (`src/infrastructure/db/`) when `DATABASE_URL` is set. Migrations in `db/` run on boot.
- `MemoryRepository` for dev and tests only. Production refuses to start without `DATABASE_URL`.

One contract suite (`test/unit/repository-contract.ts`) runs against both implementations, so they cannot drift.

```text
src/
  server.ts                    # entrypoint: picks repository, runs migrations, graceful shutdown
  app/build-app.ts             # HTTP routes, auth, webhook signature checks, expiry sweeper
  config/env.ts                # env validation; production fails fast on missing secrets
  modules/whatsapp/conversation.ts  # customer + pharmacy WhatsApp state machine
  modules/search/              # medicine matching (brand/generic/typos) and nearby search
  modules/reservations/        # reservation lifecycle: create, respond, expire, voice fallback
  modules/core/                # domain types, repository interface, memory store, demo seed
  infrastructure/db/           # Postgres repository, migrations, demo seed
  infrastructure/messaging/    # Meta Cloud, Dial and mock providers; signature verification
```

## WhatsApp flows

**Customer**

| Send | Result |
|---|---|
| `Telma 40, Crocin` | Asks for location (first time), then lists the top 3 subscribed pharmacies with confirmed stock, distance, phone and map link |
| location pin, or `22.5726, 88.3639` | Saves location; runs the pending search |
| `1` / `2` / `3` | Reserves at that pharmacy; the pharmacy gets `YES MED-xxxxxx` / `NO MED-xxxxxx` buttons |
| `HI` / `HELP` / `MENU` | Welcome and instructions |
| `STOP` / `START` | Opt out / back in |

**Pharmacy** (recognised by its registered phone number)

| Send | Result |
|---|---|
| `YES` / `NO` (optionally with `MED-xxxxxx`) | Confirms or declines the latest pending reservation; the customer is notified |
| `STOCK crocin 5` / `STOCK crocin YES` / `STOCK crocin NO` | Updates stock (quantity `0` = out of stock) |
| `HELP` | Command list |

If the WhatsApp alert to a pharmacy fails, the pharmacy gets a voice call (Dial provider). Reservations left unanswered expire after `RESERVATION_TTL_MINUTES`, and the customer is told.

Webhooks are safe to retry. Message ids are deduplicated, and a message is marked processed only after every reply was sent. A failed results message rolls back its search and returns 500, so the provider retries it.

## HTTP API

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:c74b761a6dad1ca9cf3cfc6dcd64348531a0ca527390555d25954d0031f32bd8 -->

Routes marked *admin* require a configured `ADMIN_API_KEY` and the matching `x-admin-key` header, including in development. If the key is unset, these routes return 401. Public routes stay available.

<!-- /coderabbit-ai-generated:v1 -->

| Route | Auth | Purpose |
|---|---|---|
| `GET /health`, `GET /ready` | none | Liveness; readiness (database reachable) |
| `GET/POST /webhooks/whatsapp` | Meta verify token / `X-Hub-Signature-256` | Meta Cloud webhook |
| `POST /webhooks/dial` | `X-Dial-Signature` | Dial webhook |
| `POST /searches` | none | `{customerId, latitude, longitude, medicines[≤10]}` nearby search |
| `POST /reservations` | admin | Create reservation from a search |
| `POST /pharmacy-requests/:id/respond` | admin | `{status: CONFIRMED \| CANNOT_FULFILL}` |
| `GET/POST /admin/pharmacies`, `PATCH /admin/pharmacies/:id` | admin | Onboard (starts a `TRIAL_DAYS` trial), edit, set `active` / `subscriptionActiveUntil` |
| `GET/POST /admin/medicines` | admin | Medicine catalog |
| `GET/POST /pharmacies/:id/inventory` | admin | Stock per pharmacy |
| `GET /admin/analytics/overview` | admin | Searches, success rate, reservations |
| `GET /admin/analytics/leads?since=<ms>` | admin | Leads per pharmacy (default last 30 days), the basis for billing |

Only pharmacies with `active` and `subscriptionActiveUntil > now` appear in search results.

## Run locally

```bash
pnpm install
pnpm test            # unit + integration (Postgres tests use in-process PGlite)
pnpm run typecheck
pnpm run lint
pnpm run dev         # in-memory store with demo data, mock WhatsApp provider
```

<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:16f2a5ec97b0d4880934e230b33241906cbdac564c3a4a2c59ab6f4c4c7d6e07 -->

To exercise admin routes locally, supply `ADMIN_API_KEY` to the server. To exercise inbound WhatsApp or Dial webhooks, set `WHATSAPP_APP_SECRET` or `DIAL_WEBHOOK_SECRET` and sign the requests. The mock provider still handles outbound messages locally.

With Postgres: `docker compose up -d` starts Postgres and the backend (mock provider). Compose reads `ADMIN_API_KEY` from the shell if supplied. Or set `DATABASE_URL`, then run `pnpm run db:migrate && pnpm run db:seed`.

<!-- /coderabbit-ai-generated:v1 -->

## Deploy

1. Build the image: `docker build -t healthos .` (runs as non-root `node`, `CMD node dist/src/server.js`).
2. Provision managed PostgreSQL 16 and set `DATABASE_URL`. Migrations run on boot.
3. Set `NODE_ENV=production`, `ADMIN_API_KEY`, and the provider secrets below. The server refuses to boot without them.
4. Point the Meta or Dial webhook at `https://<host>/webhooks/whatsapp` or `/webhooks/dial`.
5. Use `/ready` as the health check. `SIGTERM` closes the server gracefully.

## Environment

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `production` enforces secrets and `DATABASE_URL` |
| `PORT` | `3000` | |
| `DATABASE_URL` | empty | Empty means the in-memory store (dev only) |
| `ADMIN_API_KEY` | empty | Required in production |
| `TRIAL_DAYS` | `14` | Free trial for new pharmacies |
| `DEFAULT_SEARCH_RADIUS_KM` | `2` | Capped by each pharmacy's own radius |
| `INVENTORY_FRESH_MINUTES` | `60` | Older stock confirmations are not shown |
| `RESERVATION_TTL_MINUTES` | `15` | Pending reservations expire after this |
| `WHATSAPP_PROVIDER` | `mock` | `mock`, `cloud` or `dial` |
| `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_APP_SECRET` | | Meta Cloud |
| `DIAL_API_KEY`, `DIAL_WEBHOOK_SECRET`, `DIAL_PHONE_NUMBER`, `DIAL_BASE_URL` | | Dial |

## Known limits

- Meta only allows free-form messages within 24 hours of the user's last message. Pharmacy alerts outside that window need an approved message template.
- There is no billing integration yet. Subscriptions are set with `PATCH /admin/pharmacies/:id`.
- There is no rate limiting and no web dashboard.

## Messaging Providers

### 1. Dial Provider (`WHATSAPP_PROVIDER=dial`) — Recommended Fast Setup
Dial gives an agent a real phone number with WhatsApp, SMS, and Voice set up directly without Meta app verification bottlenecks:
- Inbound messages arrive via `POST /webhooks/dial` (`message.received` event).
- Webhook HMAC SHA-256 validation via `X-Dial-Signature` and `X-Dial-Timestamp`.
- Voice Escalation Fallback: triggers automated voice call dispatch via Dial `/v1/calls` only if WhatsApp message delivery to a pharmacy fails.
- Outbound text and interactive options formatting.

#### Dial API Contract References (Official Documentation Verification)
- **Primary Sources**:
  - `https://docs.getdial.ai/documentation/platform/webhooks.md` (Webhooks documentation, Accessed October 26, 2026)
  - `https://docs.getdial.ai/llms.txt` (API & capabilities index, Accessed October 26, 2026)
  - `https://getdial.ai/skills.md` (CLI, authentication & agent protocols, Accessed October 26, 2026)
- **Outbound Messages**: `POST https://api.getdial.ai/v1/messages` with `Authorization: Bearer <DIAL_API_KEY>`, payload `{ to, from?, body, channel?: "whatsapp" }`.
- **Outbound Voice Calls**: `POST https://api.getdial.ai/v1/calls` with payload `{ to, from?, instruction }`.
- **Inbound Webhooks**:
  - **Headers**:
    - `X-Dial-Signature`: `t=<unix-seconds>,v1=<hex-hmac>` (also supports standalone `X-Dial-Signature: <hex>` with `X-Dial-Timestamp: <unix-seconds>`).
    - `X-Dial-Event-ID`: Unique stable delivery ID for deduplication (processed-message table).
    - `X-Dial-Event-Type`: Event type (e.g., `message.received`, `webhook.ping`).
  - **Verification Scheme**: HMAC SHA-256 over `${timestamp}.${raw_request_body}` signed with webhook signing secret (`whsec_...`).
  - **Replay Protection**: Strict 300-second window (`Math.abs(Date.now() / 1000 - Number(t)) < 300`) with finite numeric validation.
<!-- coderabbit-ai-generated:v1 -->

<!-- coderabbit-ai-generated-section:v1:ca261a77f7727b0192ec3ed444c3eea755085709daea9b394bd10033446badc6 -->

  - **Retry Semantics**: Exponential backoff up to 6 delivery attempts on non-2xx responses. Handler uses atomic state rollback and post-send deduplication committing to prevent phantom side-effects across retry attempts.

For authenticated requests, HealthOS uses the signed body ID to deduplicate retries. If the ID is missing, it deduplicates identical signed deliveries using the verified signature. To deduplicate a retry signed with a new timestamp, the event must have a stable signed body ID.

<!-- /coderabbit-ai-generated:v1 -->

### 2. Connect WhatsApp Cloud API (`WHATSAPP_PROVIDER=cloud`)

1. In Meta for Developers create a Business app, add WhatsApp, and copy the phone number ID and a permanent/system-user access token.
2. Set `WHATSAPP_PROVIDER=cloud`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, and `WHATSAPP_APP_SECRET` in `.env`.
3. Expose this server over HTTPS (a tunnel is fine for development), then configure the WhatsApp webhook callback as `https://YOUR_HOST/webhooks/whatsapp` and use the same verify token.
4. Subscribe the app to the `messages` webhook field. Meta calls `GET` to verify the callback; incoming messages arrive at `POST` and are checked with `X-Hub-Signature-256` when `WHATSAPP_APP_SECRET` is set.

The current conversation loop is deterministic: medicine text without a saved location asks for a WhatsApp location; the next location creates a nearby search; later medicine text searches immediately. Duplicate WhatsApp message IDs are ignored. Use `WHATSAPP_PROVIDER=mock` until Meta credentials and a public HTTPS callback are ready.
