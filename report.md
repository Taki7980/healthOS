# HealthOS: test, hardening and readiness report

Date: 2026-11-28. Scope: the uncommitted working tree in this repo. Nothing has been committed, pushed or deployed.

## 1. What was tested and the results

All numbers below come from commands that were actually run. Logs are in `D:\healthos-smoke\*.log`.

| Check | Where | Result |
|---|---|---|
| Type check (`tsc --noEmit`) | Windows | pass |
| Lint (`eslint src test scripts`) | Windows | pass, 0 problems |
| Unit + integration tests (memory repository + PGlite Postgres) | Windows, Node | 179 pass, 1 skipped (needs a real Postgres), 13 files |
| Same suite plus the repository contract on a real Postgres 16 server | Linux container on the compose network | 207/207 pass, 14 files (applies migrations 001–004) |
| Docker image build (multi-stage, `node:22-alpine`) | Docker 29.1.3 in WSL2 on D: | pass, runtime image 66 MB |
| Compose stack (backend + Postgres 16), healthchecks | Docker | both healthy; `/health` and `/ready` 200 |
| HTTP smoke, development mode (`scripts/smoke.ts`) | container to `backend:3000` | 46/46 pass |
| HTTP smoke, production mode, signed webhooks | separate `NODE_ENV=production` container | 48/48 pass |
| Production boot without `ADMIN_API_KEY` | container | refuses to start: `Missing production configuration: ADMIN_API_KEY` |
| Runtime hardening | `docker exec` | runs as `uid=1000(node)`; root filesystem read-only (`touch /app/x` fails); `/tmp` writable; `CapEff: 0000000000000000`; `NoNewPrivs: 1` |
| Secrets in logs | production container logs | 0 occurrences of the admin key or app secret |
| Postgres exposure | compose | bound to `127.0.0.1:5432` only |

### Smoke coverage (`npm run smoke`)

The black-box smoke test drives a running deployment over HTTP only. It covers:

- **Platform:** `/health`, `/ready` (DB round trip), security headers (helmet), OpenAPI at `/docs/json`, unknown route 404.
- **Auth:** admin routes without a key or with a wrong key return 401; `POST /reservations` without a key returns 401.
- **Webhooks:** the Meta verify handshake echoes the challenge; a wrong verify token gets 403. In production mode, unsigned and forged Meta signatures get 401.
- **Shop onboarding:** create a pharmacy (201, 14-day trial set); duplicate phone 409; invalid payload 400; unknown pharmacy PATCH 404.
- **Medicines:** create a medicine with the prescription flag; duplicate 409.
- **Stock:** JSON update; unknown medicine 404; CSV import (2 rows updated, 2 rejected with reasons); inventory listing shows the imported quantity.
- **Search API:** finds the new shop with a full match; reports unmatched names, prescription-only medicines and stock freshness; more than 10 medicines 400; malformed JSON 400; bodies over 1 MB 413.
- **Customer journey on WhatsApp:**
  - greeting, medicine text, then location, which returns a `searchId`;
  - reserve option 1; a redelivered message is deduplicated;
  - out-of-list pick, invalid coordinates and unsupported media are all handled without errors.
- **Shop on WhatsApp:** the `YES` reply confirms the reservation; `STOCK <medicine> 0` marks it out of stock.
- **Analytics:** the leads endpoint shows 1 reservation, 1 confirmed for the shop; overview 200; responding to an unknown reservation 404.
- **Opt-out and subscription:** after `STOP` the customer gets no messages; a lapsed subscription hides the shop from search.
- **Dial channel:** ping works.
- **Rate limits:** the search API returns 429 `RATE_LIMITED` after 60 requests a minute per IP; `/health` is never limited.

### Edge cases covered by the automated suite

- **Concurrency:**
  - two concurrent deliveries of one WhatsApp message are handled exactly once (atomic claim with a 60 s lease);
  - a duplicate reservation id, and a second pending reservation for one search, are refused at the database (unique partial index);
  - a shop `YES` that arrives after the reservation expired, but before the sweeper ran, is refused.
- **Stock parsing:** `STOCK` and CSV share one parser: `YES`, `NO`, `0` to `999999`; anything else is rejected.
- **CSV import:**
  - CRLF line endings, blank lines and an optional header row are accepted;
  - more than 5000 rows is rejected; each bad line is reported with its line number.
- **Repository contract:** one shared contract suite runs against memory, PGlite and real Postgres, so behaviour is identical across storage backends.

## 2. Load test

Run on one laptop: a single backend container plus Postgres 16, Docker in WSL2. 50 concurrent clients ran for 20 s each, closed loop. The load generator is `D:\healthos-smoke\load.mjs`.

| Target | Requests | Throughput | p50 | p95 | p99 | Errors |
|---|---|---|---|---|---|---|
| `GET /health` (autocannon) | 141k | ~7,000 req/s | 5 ms | – | 22 ms (p97.5) | 0 |
| `GET /ready`, DB round trip (autocannon) | 64k | ~3,200 req/s | 15 ms | – | 22 ms (p97.5) | 0 |
| WhatsApp webhook, full search path, 50 distinct customers | 7,085 | ~354 req/s | 136 ms | 182 ms | 214 ms | 0 |
| Same path, 50 concurrent messages from one customer | 6,650 | ~333 req/s | 148 ms | 180 ms | 198 ms | 0 |

Memory afterwards: backend 69 MB, Postgres 76 MB.

**What this means.** One small container handles about 350 full WhatsApp searches a second. That is about 1.2 million an hour, and above Meta's default throughput of about 80 messages a second for each business phone number. So Meta's messaging limits, not this service, are the first ceiling.

**Load-tool note.** The first webhook run used autocannon's `-I` (id replacement) and every request timed out. The same requests sent one at a time took about 20 ms, and the custom generator above ran clean. The stall was most likely in the tool, not the server, but its root cause was not proven.

## 3. Path to millions of users

What already holds:

- The service keeps no state: sessions, dedupe claims and reservations all live in Postgres.
- The webhook path is idempotent: atomic claim, lease, and mark only after every send succeeded.
- Expired claims and old sessions are pruned.
- Pool size and statement timeout are set through the environment (`DB_POOL_MAX`, 10 s statement timeout).

In order, when traffic needs it:

1. **Several backend replicas behind a load balancer.** Set `TRUST_PROXY=true` so rate limits key on the real client IP. Move the rate limit store to Redis; it is in memory per instance today.
2. **PgBouncer**, transaction mode, in front of Postgres once replicas × `DB_POOL_MAX` nears the server's `max_connections`.
3. **PostGIS with a GiST index** for the nearby query once shops number in the tens of thousands. Today it uses a bounding box plus a distance check in SQL.
4. **Inbox/outbox queue.** The webhook stores the message and acknowledges at once; workers process it and send replies. This keeps webhook latency flat during Meta bursts and adds retry with backoff on Meta errors 130429 (rate limit), 131056 (pair rate limit) and 131047 (24 h window closed).
5. Move the sweeper (reservation expiry and pruning) to a single scheduled job once there are several replicas. Today every replica runs it. That is safe, because the state changes are compare-and-set, but wasteful.

## 4. Competitors and where HealthOS is different

From research earlier in this project (company websites and news, 2025–2026). Treat the details as directional and confirm them before external use.

| Player | Model | Gap HealthOS fills |
|---|---|---|
| Tata 1mg, PharmEasy, Apollo 24/7, Netmeds, Truemeds | E-pharmacy: central warehouses, delivery in hours to days, app install | Medicine **now**, from a shop the customer can walk to. No app, works on WhatsApp. |
| MedPlus, Apollo stores | Own chain stores, with a stock check in their app | Covers **independent** chemists (most of India's roughly 9 lakh+ retail pharmacies), not one chain |
| Dawaa Dost, Jan Aushadhi Sugam | Generic or Jan Aushadhi store locator | Live stock per shop and a reservation, not only a store list |
| Marg ERP, GoFrugal | Billing software for chemists | Not a competitor. A data source: the CSV import takes their stock export |
| GoodRx (US) | Price comparison and coupons | A price feature is possible later; not in scope now |

Already built from this analysis:

- Reservation with a shop confirmation inside 15 minutes.
- "Stock checked N min ago" freshness.
- Prescription-only warnings.
- Unrecognised-name feedback.
- CSV stock import from billing software.
- A free trial, then a subscription gate.
- A leads report for per-lead billing.

Not built: delivery, price comparison, and payments in chat.

## 5. Known gaps before charging money

| Gap | Impact | Suggested next step |
|---|---|---|
| No billing integration | Subscriptions are set by hand through `PATCH /admin/pharmacies/:id` (`subscriptionActiveUntil`) | Razorpay subscriptions, with a webhook that extends `subscriptionActiveUntil` |
| Meta 24 h window and template rule not enforced | Messages to a shop or customer outside the window fail with error 131047 | Approved utility templates for reservation requests, and a fallback to a template when the window has closed |
| Mock messaging provider allowed in production | Misconfiguration silently sends nothing | Refuse `WHATSAPP_PROVIDER=mock` when `NODE_ENV=production` |
| Rate limit in memory per instance | Limits multiply with replicas | Redis store (see section 3) |
| Migrations not wrapped in transactions | A failed migration can leave a partial schema | Wrap each file in `BEGIN/COMMIT` |
| CSV import splits on commas without handling quotes | Names containing commas are rejected | Use a CSV parser if shops send such names |
| `POST /reservations` needs the admin key | A third-party web client cannot reserve directly | Fine for now; WhatsApp is the customer channel |
| DPDP Act 2023 (phone numbers are personal data) | Consent, retention and erasure duties | Not verified. Get legal review; sessions are already pruned, and STOP opts out |
| Stale `package-lock.json` next to `pnpm-lock.yaml` | Confusing, and npm installs can drift | Delete it after confirming nobody uses npm installs |
| Translations not reviewed by native speakers | Wrong or odd wording erodes trust | Native-speaker review of `i18n.ts` before launch |
| Live Sarvam and Meta media calls not tested | Voice and prescription links may fail on first real use | One end-to-end test with real keys on a test number |
| Shop phone number shown in search results before reserving | Customers can bypass the reservation, so leads go untracked | Product decision: show it only after the shop confirms |

## 6. How to reproduce

```bash
pnpm install && pnpm run typecheck && pnpm run lint && pnpm test
docker compose up -d --build --wait
docker compose exec backend node dist/scripts/seed.js
SMOKE_URL=http://localhost:3000 ADMIN_API_KEY=local-admin-key pnpm run smoke
# real-Postgres contract tests
TEST_DATABASE_URL=postgres://medicine:medicine@localhost:5432/postgres pnpm test
```

**Windows note.** Docker runs inside the WSL2 distro `healthos-docker`, whose disk is at `D:\WSL\healthos-docker`. WSL stops the distro, and with it the containers, when no WSL session is open. `restart: unless-stopped` brings the stack back when the distro starts again.

## 7. Council review

Round 1 reviewed the hardening work, before the assistant features in section 8 were built. Each finding was checked against the code; the confirmed ones were fixed and are covered by the tests in section 1.

| Delegate | Round 1 |
|---|---|
| Claude Opus | 6/10 |
| Codex (GPT) | 6/10 |
| Google | provider unreachable, no score (not substituted) |

The assistant features in section 8 have not had a council review yet.

## 8. Assistant features: languages, voice, guardrail, prescriptions

### Languages

- 11 languages: English, Hindi, Bengali, Marathi, Telugu, Tamil, Gujarati, Kannada, Malayalam, Punjabi, Odia. All bot text is in `src/modules/whatsapp/i18n.ts`.
- The customer sends `LANGUAGE` (or `LANG`, `BHASHA`). The bot lists each language in its own script with the English name, for example `বাংলা (Bengali)`. Typing the name, in English or in the script, switches the chat.
- When a customer has not chosen a language, the first search results carry a one-line hint about `LANGUAGE`.
- Medicine names typed in an Indian script are transliterated to Latin with Sarvam `/transliterate`, matched against the catalogue, and the chat switches to that script's language.
- If Sarvam is down, the original text is kept and is reported as not recognised. The webhook does not fail.
- The translations are machine-drafted. **A native speaker must review them before launch.**

### Voice notes

- Flow: WhatsApp audio, then Meta media download (1 MB cap, which is about 1 minute of Opus), then Sarvam `speech-to-text` (`saaras:v4`, `mode=translate`, `language_code=unknown`). That returns English text and the detected language.
- Medicine names are pulled from the transcript with catalogue n-gram matching. There is no LLM.
- The bot replies "I heard: Telma 40, Paracetamol 500. Reply YES to search", in the detected language. Any other message drops the pending voice note.
- If the audio is too long, or no medicine is heard, the customer is asked to type the name.
- If Sarvam fails, the customer is told voice is unavailable and asked to type. The webhook still returns 200, so Meta does not retry into silence.
- Cost: Sarvam lists ₹30 per hour of audio, so a 10 s note costs about ₹0.08. Not verified against a live key.
- Media downloads send the Meta token only to `https://` hosts under `fbsbx.com`, `facebook.com` or `whatsapp.net`, with redirects off. Sarvam errors are logged by HTTP status only, never with the response body, which can echo patient speech.

### Guardrail (no selling, no chat)

- The customer path has no LLM. Every reply is fixed, translated text, so nobody can prompt-inject the bot into giving medical advice or selling.
- A message that reads like a question or a sentence (a `?`, a question word in English or Hinglish, or 5+ words without commas) is searched for medicine names first. If none are found, the customer gets the boundary message only. It says the bot finds nearby stock, and nothing else, and to ask a doctor or pharmacist.
- This also keeps the bot within Meta's 2026 rule against general-purpose AI chatbots on WhatsApp Business. Task-specific bots are allowed.
- HealthOS never takes payment, never sells and never delivers. The confirmation tells the customer to pay at the shop counter, and gives the shop's address, phone and a map link.

### Prescriptions: one-time view

- This is only active when `PUBLIC_BASE_URL` is set (https in production) and the provider can download media.
- After a shop confirms (YES), a customer whose search included a prescription-only medicine is asked to send a photo of the prescription.
- The photo is forwarded only to the shop that confirmed that customer's reservation. Without a confirmed reservation, nothing is forwarded.
- The shop gets a link: `https://<host>/rx/<43-char token>`.
  - Only the SHA-256 of the token is stored.
  - The link expires after 2 hours.
  - The image stays on Meta; HealthOS stores no copy.
- `GET` shows a "View prescription" button only, so WhatsApp link previews do not use up the view. `POST` streams the image once.
  - The consume is atomic in the database, so of two clicks, only one wins.
  - Responses send `no-store`, `noindex` and `no-referrer`.
  - Only JPEG, PNG and WebP are served; SVG and other types get 410.
  - The route is rate limited to 20 a minute.
- Limits:
  - "Opens once" cannot stop a screenshot.
  - The shop must still check the original prescription at pickup. That is its legal duty; the onboarding guide says so.
  - Meta keeps media for a limited time. Retention was not verified.

### Plans and the Pro report

- Each pharmacy has `plan`: `basic` (the default) or `pro`. The admin sets it with `PATCH /admin/pharmacies/:id {"plan":"pro"}`.
- A Pro shop sends `REPORT` on WhatsApp and gets its last 30 days of requests and confirmations, plus the medicines customers searched for nearby that the shop did not have in stock (a count of distinct customers).
- A basic shop gets an upgrade note instead.

## 9. Subscription tiers and AI analytics: feasibility

Suggested tiers. Prices are a hypothesis to test in the pilot.

| Tier | What the shop gets |
|---|---|
| Basic | Listing in search, reservations, stock by WhatsApp or CSV, prescription links |
| Pro | Everything in Basic, plus the `REPORT` demand report: missed demand nearby, confirmation rate |
| Pro + AI (later) | A weekly plain-language summary in the shop's language, for example "Telma 40 was asked for 14 times within 2 km; restock" |

AI analytics is feasible and cheap, under these conditions:

- The numbers come from SQL (`demandNear`, `pharmacyLeads`). The LLM only phrases an aggregate table. It never sees customer phone numbers, and it never answers customers.
- A weekly summary for each Pro shop is about 1–2k tokens. With a small hosted model through an API (Claude Haiku-class), that is about ₹0.1–0.5 per shop per month. Not measured.
- Use the provider APIs, not the Claude Code, Codex or OpenCode CLIs. The CLIs are developer tools; a production batch job needs API keys, retries and per-call cost tracking.
- It is not built. Build it after the pilot shows that shops read `REPORT`.

Billing is still manual: the admin sets `plan` and `subscriptionActiveUntil`. Razorpay subscriptions plus a webhook that sets both fields is the next step once shops pay.

## 10. Autonomous ops agent ("Hermes"): proposed design, not built

The goals are 24/7 monitoring, self-healing, redeploy, subscription follow-ups and payment reminders. The design keeps a human in the loop for anything that is irreversible or touches money.

| Capability | Agent may do alone | Needs a human |
|---|---|---|
| Monitoring | Poll `/health`, `/ready` and error logs; alert the founder on WhatsApp or email | — |
| Healing | Restart a crashed container (`restart: unless-stopped` already does this) | Schema changes, data fixes |
| Fixing code | Open a pull request with a fix and passing tests | Merge and deploy |
| Subscriptions | Draft reminders for shops whose `subscriptionActiveUntil` is within 3 days | Send them, until templates and wording are approved; any refund or charge |
| Follow-ups | List shops with a low confirmation rate or stale stock | Calls and messages to shops |

Integration points:

- read-only admin API key scopes (to add: `GET` only);
- the existing `/admin/analytics/*` routes;
- Docker or the host for restarts;
- GitHub for pull requests.

Why not fully autonomous:

- An agent that can deploy, or message shops, unattended can take down production or burn the Meta number's quality rating.
- DPDP makes it a data processor of customer phone numbers.

Start with monitoring and draft-only actions.
