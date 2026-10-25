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

## Connect WhatsApp Cloud API

1. In Meta for Developers create a Business app, add WhatsApp, and copy the phone number ID and a permanent/system-user access token.
2. Set `WHATSAPP_PROVIDER=cloud`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_VERIFY_TOKEN`, and `WHATSAPP_APP_SECRET` in `.env`.
3. Expose this server over HTTPS (a tunnel is fine for development), then configure the WhatsApp webhook callback as `https://YOUR_HOST/webhooks/whatsapp` and use the same verify token.
4. Subscribe the app to the `messages` webhook field. Meta calls `GET` to verify the callback; incoming messages arrive at `POST` and are checked with `X-Hub-Signature-256` when `WHATSAPP_APP_SECRET` is set.

The current conversation loop is deterministic: medicine text without a saved location asks for a WhatsApp location; the next location creates a nearby search; later medicine text searches immediately. Duplicate WhatsApp message IDs are ignored. Use `WHATSAPP_PROVIDER=mock` until Meta credentials and a public HTTPS callback are ready.
