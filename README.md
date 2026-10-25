# Medicine Finder Backend

Small Fastify modular-monolith pilot for WhatsApp-first nearby medicine search.

## Structure

```text
src/
  server.ts                 # process entrypoint
  app/build-app.ts          # Fastify composition and HTTP wiring
  config/env.ts             # environment-derived settings
  common/errors.ts          # shared error vocabulary
  modules/core/domain.ts    # entities and deterministic search primitives
  modules/search/           # search boundary exports
  modules/inventory/        # inventory boundary exports
  modules/reservations/     # reservation boundary exports
  modules/whatsapp/         # conversation boundary exports
  infrastructure/messaging/ # mock and Meta Cloud providers
  routes/                   # reserved for extracted route modules
```

The supplied research report is a generic B2B SaaS planning template, not a medicine-domain specification. The code keeps its useful advice—modular boundaries, measurable pilots, privacy/security—without inventing project-management features that do not belong in this product.

```mermaid
flowchart TD
    C["Customer (WhatsApp)"] -->|1. Text Query e.g. Paracetamol| W["WhatsApp Cloud API"]
    W -->|2. Webhook Event with X-Hub-Signature-256| A["Fastify API (App Router)"]
    
    subgraph ConversationEngine ["State Machine Loop"]
        A --> StateCheck{"Customer Has Location?"}
        StateCheck -->|No| RequestLocation["Prompt Customer for GPS Pin via WhatsApp"]
        StateCheck -->|Yes| ExecSearch["Trigger Geospatial Search"]
        RequestLocation -->|Customer sends location pin| UpdateLocation["Store Coordinates & ExecSearch"]
    end
    
    subgraph Fulfilment ["Inventory & Radius Engine"]
        ExecSearch --> Haversine["Geospatial Haversine Filter (<= 5km)"]
        Haversine --> InventoryCheck["Match Pharmacy Stock & Operating Hours"]
        InventoryCheck --> FormattedList["Assemble Top 3 Closest Pharmacies + Direct Call Link"]
    end
    
    FormattedList --> SendWA["Outbound WhatsApp Response"]
    SendWA --> C
```

## Run

```bash
npm install
npm run build
npm test
npm run dev
```

`POST /searches` accepts `{customerId, latitude, longitude, medicines}`. `GET /health` and `/docs` are available. Set `WHATSAPP_PROVIDER=cloud` plus Meta credentials for production; default mock mode stores outbound messages in memory. Apply `db/001_init.sql` to PostgreSQL and use `docker compose up -d` for the local stack.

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
    - `X-Dial-Event-ID`: Unique stable delivery ID for deduplication (`store.processedMessages`).
    - `X-Dial-Event-Type`: Event type (e.g., `message.received`, `webhook.ping`).
  - **Verification Scheme**: HMAC SHA-256 over `${timestamp}.${raw_request_body}` signed with webhook signing secret (`whsec_...`).
  - **Replay Protection**: Strict 300-second window (`Math.abs(Date.now() / 1000 - Number(t)) < 300`) with finite numeric validation.
  - **Retry Semantics**: Exponential backoff up to 6 delivery attempts on non-2xx responses. Handler uses atomic state rollback and post-send deduplication committing to prevent phantom side-effects across retry attempts.

### 2. Connect WhatsApp Cloud API (`WHATSAPP_PROVIDER=cloud`)

1. In Meta for Developers create a Business app, add WhatsApp, and copy the phone number ID and a permanent/system-user access token.
2. Set `WHATSAPP_PROVIDER=cloud`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, and `WHATSAPP_APP_SECRET` in `.env`.
3. Expose this server over HTTPS (a tunnel is fine for development), then configure the WhatsApp webhook callback as `https://YOUR_HOST/webhooks/whatsapp` and use the same verify token.
4. Subscribe the app to the `messages` webhook field. Meta calls `GET` to verify the callback; incoming messages arrive at `POST` and are checked with `X-Hub-Signature-256` when `WHATSAPP_APP_SECRET` is set.

The current conversation loop is deterministic: medicine text without a saved location asks for a WhatsApp location; the next location creates a nearby search; later medicine text searches immediately. Duplicate WhatsApp message IDs are ignored. Use `WHATSAPP_PROVIDER=mock` until Meta credentials and a public HTTPS callback are ready.
