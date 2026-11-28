# healthOS: business plan and go-to-market

Status: draft for pilot planning, 2026-11-28. Every number marked (assumption) is a guess to validate in the pilot. Legal items are questions for counsel, not legal advice. Verify with an Indian lawyer before launch.

## 1. What the product does

A customer texts a medicine name on WhatsApp, shares location, and gets up to 3 nearby pharmacies that have the medicine in stock. The customer picks one and the pharmacy gets a reservation. The customer pays the pharmacy in the shop.

healthOS is not an online pharmacy. It does not sell medicines, deliver them, or take customer payments. Pickup and prescription checks happen in the shop.

## 2. Value propositions

- Customer (free): "Find the nearest chemist that has your medicine, before you walk there."
- Pharmacy (paid): "Get customers who would otherwise walk to the next shop."

## 3. Ideal customer profile

Who first:
- Independent chemists, owner-operated, 1 to 2 outlets, 1 to 4 staff.
- Tier-1 and tier-2 city neighbourhoods, where the next chemist is 300 m to 2 km away.
- Already reachable on WhatsApp (suppliers, regular customers, reminders).
- Serve walk-in customers who need a medicine today.

Why they would pay:
- A walk-in who finds the shop out of stock leaves and buys at the next shop. The bot sends that customer here before they leave home.
- E-pharmacies and quick-commerce apps deliver, but many customers need a medicine within the hour and prefer to collect it. healthOS keeps the sale in the local shop and does not take a delivery commission.
- The owner pays for leads, not for software. The subscription is judged against the sales it brings.

Who is a poor fit at first:
- Chains with central procurement and their own apps. Long sales cycle, different buyer.
- Shops with no smartphone or WhatsApp use. They cannot send stock updates.

Risk to the thesis: the product only helps if the shop has stock and replies. Section 9 covers this.

## 4. Pricing (all numbers are assumptions)

Three simple options, plus a 14-day free trial (default `TRIAL_DAYS=14`).

| Option | Price (INR) | Who it suits |
|---|---|---|
| Listed | 799 per month, flat | Shops with steady walk-in traffic |
| Pay per lead | 30 per confirmed reservation, capped at 799 per month, no base fee | Shops that doubt the value and want to start small |
| Founding partner | 399 per month for 6 months, then Listed | First 20 pilot shops, in exchange for case-study use and fast feedback |

Notes:
- "Confirmed" means the pharmacy replied YES. The product cannot verify that the customer collected the medicine, so billing does not depend on pickup.
- The cap keeps the pay-per-lead option predictable. It costs the same as Listed once a shop passes about 27 confirmed leads a month.

Break-even sketch (assumption, per shop, per month):
- Gross margin on a medicine basket: assume 60 to 100 INR (basket 300 to 400 INR at 15 to 25 percent margin).
- Listed at 799 INR pays off if it brings about 8 to 13 extra sales a month. Test this in the pilot.
- Pay-per-lead at 30 INR takes about 30 to 50 percent of the margin per lead. Fair, but it leaves less room for later price rises.

Platform-level break-even (assumption):
- Fixed costs (hosting, managed Postgres, domain, number, tools): about 3,000 to 6,000 INR a month. Confirm with vendor pricing.
- Variable cost per shop (WhatsApp messages, see section 5): placeholder 150 INR a month.
- Shops needed to cover fixed costs at 799 INR: about 6 to 10.

The real cost is founder time, not infrastructure. Assume 6 hours per paid shop to find, visit, onboard and support, plus 1 hour a month afterwards. At 50 shops, revenue is about 40,000 INR a month (assumption). That supports one person, not a team. Plan the next stage around that.

## 5. Unit economics inputs

Fill these in before the pilot starts.

| Input | Status | Source |
|---|---|---|
| WhatsApp conversation charges | Unknown. Meta changes rates by country, category and date. | Meta's WhatsApp Business Platform pricing page. Check it on the day you set prices. Do not use a rate from this document or from memory. |
| Template messages (pharmacy alerts sent outside the 24-hour window) | Unknown. May need an approved template and cost per message. | Meta's current messaging policy and pricing. |
| Customer-opened conversations | Unknown whether free or charged under current rules. | Meta's pricing page. |
| Hosting (app) | Placeholder | Vendor pricing |
| Postgres | Placeholder | Vendor pricing |
| Payment collection (pilot) | UPI or bank transfer, invoice by hand | Founder decision |
| GST on subscription | Likely applies. Confirm. | Chartered accountant |

Pharmacy alerts are the main cost risk. A reservation alert goes to the pharmacy. If the pharmacy has not messaged in the last 24 hours, the alert may need a template. Check this with a test before the pilot.

## 6. Launch plan

### Pilot scope

- One neighbourhood, about a 2 km radius (matches the default `searchRadiusKm` of 2).
- 20 to 30 pharmacies. Aim for 25.
- Founding partner pricing for the first 20 shops.

### Metrics the product already tracks

Definitions proposed here. Check each one against the admin analytics code before reporting it.

- Search success rate: searches that return at least 1 pharmacy, divided by all searches.
- Reservation confirm rate: confirmed reservations divided by reservations that reached an end state (confirmed, declined, expired). Pending ones are excluded.
- Leads per pharmacy: confirmed reservations per pharmacy per month (from the per-pharmacy leads report).

Targets for a go or no-go decision at week 8 (assumption):
- At least 60 percent of pilot shops send at least one stock update per week.
- Search success rate at least 60 percent.
- Reservation confirm rate at least 50 percent.
- At least 8 confirmed leads per active shop per month.
- At least 40 percent of trials convert to paid.

### Week by week

| Week | Focus | Exit check |
|---|---|---|
| 1 | Map the neighbourhood (about 40 chemists within 2 km). Make the pitch and pilot terms. Check Meta number and template status. | Target list of 30 shops. |
| 2 | Visit and onboard shops. Register them through the admin API. Collect top 20 medicines per shop. | 20 shops registered, stock loaded. |
| 3 | Soft launch. QR posters in the first 20 shops. Test searches daily. Fix bugs found by real users. | First real searches and reservations. |
| 4 | Onboard the remaining shops. First weekly check-ins. | 25 shops live. |
| 5 | Review metrics for weeks 2 to 4. Adjust stock-update prompts and reply wording. First trials end; offer the founding price. | Conversion data for the first trial cohort. |
| 6 | Second wave of QR posters. Local WhatsApp groups, opt-in only (section 7). Compare pricing options. | Lead volume trend. |
| 7 | Churn interviews with any shop that stopped updating stock. Check opt-out handling (STOP) with a test. | Churn causes written down. |
| 8 | Pilot review against the targets above. Decide: expand, fix and extend, or stop. | Go, extend or stop decision. |

### How to get the first customers

- Walk-in sales: founder visits shops with the pitch (see the onboarding doc). This is the main channel for the pilot.
- QR posters in the shops: the QR opens a WhatsApp chat with the bot and a prefilled "Hi". The customer starts the conversation, so the consent starts with them.
- Local WhatsApp groups (residents' groups, neighbourhood groups): only with the group admin's agreement, and only as a message the member chooses to reply to. No bulk messages to phone lists.
- Do not buy phone lists. Do not message numbers that have not asked for the service.

## 7. Compliance checklist for counsel

Not legal advice. Verify each point with an Indian lawyer before launch. Do not rely on section numbers from this document. Confirm them from the official text.

### Personal data (Digital Personal Data Protection Act, 2023, and the rules made under it)

- [ ] Confirm the current status of the DPDP Rules and phase-in dates. Rules and timelines have been notified in stages.
- [ ] Customer data we hold: phone number and location (both personal data). Confirm the notice and consent wording shown on first contact.
- [ ] Consent: free, specific, informed, and withdrawable. STOP must work and be honoured.
- [ ] Purpose limitation: use location only to find pharmacies. No marketing use, no sale of data.
- [ ] Retention: define how long searches, sessions and reservations are kept. Define deletion on request. Current code keeps sessions for about 24 hours in memory; confirm the database retention policy.
- [ ] Pharmacy data: name, phone, address, GPS. Sole proprietors' numbers are personal data too. Get the pharmacy's consent in the onboarding agreement.
- [ ] Security safeguards and breach handling process, including who to notify and how fast.
- [ ] Data location: confirm whether any rule requires India-hosted storage for this data type. Check where Meta and the hosting provider process the data.
- [ ] Data principal rights: access and correction requests, and a named contact.

### WhatsApp Business messaging policy

- [ ] Customer conversations are started by the customer (QR or direct message). No cold outreach to customer numbers.
- [ ] Opt-out: STOP is supported by the bot (per the product spec). Test it and confirm the reply and the stored opt-out.
- [ ] Pharmacy alerts outside the 24-hour window use approved templates.
- [ ] No spam or unsolicited promotions. Keep the message volume low and relevant.
- [ ] Check the Meta Business account and number status. Watch quality rating and block rate weekly.

### Drugs and Cosmetics Act and prescription medicines

- [ ] healthOS shows availability and holds stock. It does not sell, dispense or deliver. Confirm that a reservation of a prescription-only medicine does not count as sale or dispensing.
- [ ] Ask counsel whether any restriction applies to showing stock of prescription-only (Schedule H and X type) medicines to the public.
- [ ] Pharmacy keeps responsibility for prescription checks, licence and records. Put this in the pharmacy terms.

### Medical advice and disclaimers

- [ ] The bot sends a no-medical-advice disclaimer. Confirm the exact text with counsel.
- [ ] Confirm that the product's messages do not count as medical or pharmacy advice under professional conduct rules.

### Consumer and e-commerce rules

- [ ] Check whether the Consumer Protection (E-Commerce) Rules, 2020 apply. The product does not sell, but counsel should confirm the service is outside their scope.
- [ ] Pharmacy terms: stock data is supplied by the pharmacy. healthOS does not guarantee stock. Limit liability for wrong stock data.
- [ ] Customer terms: availability is information only. Final price and sale happen in the shop.

### Security reporting

- [ ] Confirm incident reporting duties under the IT Act, 2000 and CERT-In directions.

### Business and tax

- [ ] GST on subscriptions and pay-per-lead fees (CA to confirm).
- [ ] Pharmacy subscription contract, including trial, renewal, cancellation and refund terms.
- [ ] Trademark check for the name "healthOS" before printing posters.

## 8. Risks and mitigations

| Risk | Effect | Mitigation |
|---|---|---|
| Stale stock data | Customer walks to a shop with no stock. Trust drops fast. | Show when stock was last confirmed. Treat old stock as unknown, not in stock (partly in code: `lastConfirmedAt`, `UNKNOWN`). Ask shops for daily top-20 updates. Track "no-show" complaints. |
| Pharmacy does not reply | Reservation expires after 15 minutes. Customer is let down. | Track reply time per shop. Warn shops after misses. Drop shops that miss repeatedly from results. Test the reminder flow before launch. |
| Abuse or spam (fake reservations, repeated searches) | Pharmacies get noise, stop replying. | Per-IP rate limits are built (300/min, tighter on webhooks and `/rx`). Add per-number limits if abuse shows up. Watch for repeat numbers and bulk patterns. |
| Meta account restriction or ban | Bot goes silent for all shops. | Opt-out handling, low message volume, approved templates only, weekly quality check, a second business number ready. |
| Pharmacy gives wrong stock on purpose | Customer harm and lost trust. | Reservation feedback from customers. Remove shops with repeated complaints. |
| Regulatory change (DPDP rules, drug rules) | Forced product change. | Counsel review before launch and every six months. |
| Cost of WhatsApp messages grows faster than revenue | Margin shrinks. | Track cost per shop per month from week 1. Set a cap on alerts per shop if needed. |
| Founder time is the bottleneck | Growth stops at the founder's capacity. | Measure hours per paid shop. Write the onboarding script so a second person can run it. |
| Shops churn after trial | Revenue stays flat. | Weekly check-in (see the onboarding doc). Churn interview for every lost shop. |

## 9. Deliberately not built yet

- Billing integration. Subscriptions are set by the admin with `PATCH /admin/pharmacies/:id` (`subscriptionActiveUntil`).
- Pharmacy web dashboard. Shops update stock by WhatsApp.
- Native-speaker review of the translated bot messages (11 languages are built; see `report.md`).
- Payments of any kind, including from customers.
- Delivery and online sales. Prescriptions are only forwarded to the shop that confirmed (one-time link); HealthOS never checks or dispenses.

Decision point: add billing and rate limiting only after the pilot shows willingness to pay and real abuse. Until then, manual invoices and admin-set subscriptions are enough for 25 shops.

## 10. Open questions

- Which WhatsApp number and business account will the pilot use, and is its status confirmed?
- Current Meta pricing for pharmacy alerts and customer conversations (check on the day).
- Final price points after the first 5 conversations with shops.
- Counsel answers on sections 7 (personal data, prescription medicines, e-commerce rules).
- Who will do the walk-in sales in week 2 to 4?
