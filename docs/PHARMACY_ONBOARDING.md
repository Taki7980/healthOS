# Pharmacy onboarding

Use with `docs/BUSINESS.md`. Prices are assumptions to confirm before use.

## 60-second pitch

"Hi, I am [name] from healthOS. Quick question: how many times a week does someone walk in, ask for a medicine, and leave because you don't have it?

We run a WhatsApp service for this area. When someone nearby texts a medicine name and shares their location, we show the three closest chemists who have it in stock. You get a reservation alert on WhatsApp. You reply YES or NO. If you say YES, the customer comes to your shop.

You don't need a new app or a login. You send a short stock update for your top medicines, and you reply to alerts. Customers don't pay us, and we don't deliver or sell anything. The sale stays with you.

You get 14 days free. After that it is [799] rupees a month, or [30] rupees for each reservation you confirm, capped at [799]. If it doesn't bring you customers, stop and we stop listing you.

Can I set up your shop today? It takes about 15 minutes, and I'll send your top 20 medicines to fill in."

## Objections

1. "I already have enough customers."
   Reply: "This isn't new customers. It's the person who would have walked to the shop next door. Ask yourself how often you say 'sorry, not in stock' in a week."

2. "I don't have time to update stock."
   Reply: "Start with your top 20 medicines. One WhatsApp message a day takes under two minutes, for example `STOCK Paracetamol 500 YES`. Skip any medicine you don't want to track."

3. "Will I get spam or fake customers?"
   Reply: "Customers only reach us when they text the service and share location. Nothing reaches you unless someone asks for a medicine nearby. You decide YES or NO for each request, and a request expires after 15 minutes."

4. "Why pay? I could get this for free somewhere else."
   Reply: "The first 14 days are free. After that, the price is for results. If a reservation doesn't turn into a sale, you have lost nothing but the monthly fee, and you can stop at any time." (Confirm the cancellation terms with counsel before using this line.)

5. "Apps and quick-commerce already deliver medicines."
   Reply: "Some customers need medicine now and want to collect it. We send them to your counter, so you keep the sale and the customer, and no delivery commission is taken."

## Onboarding steps

1. Visit. Get agreement to the pilot terms, the consent for showing your name, phone, address and location to customers, and a list of your top 20 medicines.
2. Confirm the WhatsApp number that will receive alerts. Write it down with the shop's name.
3. Take the GPS location at the shop door with a phone.
4. Admin registers the shop: `POST /admin/pharmacies` with `name`, `phoneNumber`, `latitude`, `longitude`. The request is strict and accepts only these fields. Confirm the subscription end date is set to the trial end (default 14 days). Confirm this in the build before the visit.
5. Pharmacy sends `STOCK` updates for the top 20 medicines, one per message or all in one visit. Admin can also enter them through the inventory endpoint.
6. Test reservation: a team member sends a search from a test phone near the shop. The pharmacy replies YES. Confirm the customer gets the result and the reservation shows as confirmed in the admin view. Test a request left without a reply to confirm it expires after 15 minutes.
7. Leave a QR poster for the counter (QR opens WhatsApp with "Hi" prefilled).
8. Set a day 7 check-in call.

## Command card (print on A5, one side)

```
healthOS - pharmacy WhatsApp commands

Stock update:
  STOCK <medicine> YES     we have it
  STOCK <medicine> NO      we do not have it
  STOCK <medicine> 12      we have 12 units

Reservation alert:
  YES                      confirm, customer is coming
  NO                       cannot fulfil

Help:
  HELP                     show this card

Customers pay the shop, not healthOS.
We do not sell or deliver medicines.
Prescription checks happen in the shop.
```

Before printing: confirm each command works in the current build. The code reviewed for this document uses `CONFIRM` and `CANNOT_FULFILL` as the reservation button labels, which does not match `YES` and `NO`. `HELP` and `STOCK` parsing were not confirmed in that code. Fix one side so the card matches the bot.

## Weekly check-in (10 minutes, same day each week)

1. Pull the week's numbers from the admin analytics: searches in radius, reservations, confirmed, expired.
2. Check each shop's last stock update. Flag any shop with no update in 7 days.
3. Call each shop. Ask three questions:
   - Did you get alerts this week? Did you reply in time?
   - Which medicines do customers ask for that you don't list?
   - Anything wrong with the bot or the reply wording?
4. Fix what you can the same day. Log anything for the product.
5. Churn flag: no stock update and no reservations for 14 days. Visit in person. If the shop wants to stop, ask why, write the reason down, and stop listing it at the end of its subscription period.
6. Share one useful number with each shop: "You confirmed N reservations this week."
