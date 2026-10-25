# HealthOS — AI Agent Entry Point

This project is wired to the AI Workflow control plane at D:/business/Ai-workflow.

## Before any non-trivial task

Run from D:/business/Ai-workflow:

`ash
python -m ai_workflow route TASK
python -m ai_workflow brief TASK --format markdown
`

## Quick lanes

| Lane | When | Tokens |
|---|---|---|
| **Answer** | Read-only lookup / explain | 1 200 est. |
| **Small** | Single-file, low-risk edit | 2 500 est. |
| **Full** | Multi-file / ambiguous / high-risk | 6 000 est. |

## Always Full/High-Risk (never downgrade)

- auth / security / webhook / WHATSAPP_APP_SECRET
- schema / migration / PostgreSQL / PostGIS
- POST /searches contract shape
- reservation lifecycle / payment / PII / phone number
- deploy / production

## Module map (source: D:/business/healthOS/src/)

| Path | Domain |
|---|---|
| modules/core/domain.ts | Entities, Store, distanceKm, normalizeMedicine |
| modules/search/ | Nearby medicine search |
| modules/inventory/ | Stock availability |
| modules/reservations/ | Reservation lifecycle |
| modules/whatsapp/ | WhatsApp conversation state machine |
| infrastructure/messaging/ | Meta Cloud + mock providers |
| app/build-app.ts | Fastify composition and HTTP wiring |
| config/env.ts | Environment config |
| common/errors.ts | Shared error vocabulary |

## Verification commands

`ash
npm test
npm run test:integration
npm run typecheck
npm run lint
`

## Superpowers

Full-lane work uses Superpowers (detected). Brief emits execution_provider: superpowers.
Use subagent-driven-development for approved plans; executing-plans as sequential fallback.

## Code Review Graph

CRG is installed but needs a graph. For structural queries:

`ash
code-review-graph build
python -m ai_workflow context TASK --symbol Symbol
`

## Durable memory

`ash
python -m ai_workflow memory search keyword
python -m ai_workflow memory add --type decision --keywords k1 k2 --summary TEXT
`
