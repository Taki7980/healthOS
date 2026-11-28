# HealthOS for your pharmacy: simple guide

This guide is for the shop owner and staff. You do not need to know any tech.

## What HealthOS does for your shop

- Someone near your shop searches for a medicine on WhatsApp.
- They share their location.
- We show them up to 3 nearby chemists who have it in stock.
- You get a message on WhatsApp. You reply YES or NO.
- If you say YES, the customer comes to your shop.

We do not sell medicines. We do not deliver. We do not take money from customers.
Customers pay you, in your shop.

You do not need a new app or a login. You only need WhatsApp.

## What you need

- A smartphone with WhatsApp.
- The WhatsApp number that you gave to HealthOS. This number is your shop's ID.
- Someone who can reply to messages quickly, during shop hours.

Messages from your shop number are always treated as shop messages.
So do not search for medicines from your shop number. Use another phone to test.

## Getting started

1. A HealthOS person visits your shop.
2. You agree to the pilot terms. You agree that customers can see your shop name,
   phone number, address and location.
3. You give us the WhatsApp number that will receive requests, with the country code (91 for India).
4. We take your shop location at your shop door.
5. HealthOS registers your shop.
6. Send stock for your top 20 medicines. You can send them one by one or all together.
7. A HealthOS person tests one request with you, so you know how it works.
8. You get a QR poster for your counter. Customers scan it to start a chat with us.
9. About 7 days later, we call you to see how it is going.

## Your free trial

- You get 14 days free.
- Your HealthOS contact will tell you your exact end date.
- Your HealthOS contact will confirm the price before the trial ends.
- If your subscription is not active, your shop is hidden from customer searches.

## Daily routine

- Every morning: check your top medicines and update their stock.
- Update again when a medicine runs out or comes back.
- Answer requests fast. A request expires after 15 minutes.
- If you cannot reply, let the request expire. The customer is told it has expired.

Customers see when your stock was last checked, like "stock checked 12 min ago".
Stock that has not been updated for a while is not shown as confirmed.

## Answering a request

You get a message from HealthOS. It has a request ID, like `MED-123456`.

Reply with one of these:

```
YES
```
You have the medicine. The customer is coming.

```
NO
```
You cannot give the medicine.

```
YES MED-123456
```
Use the ID when you have more than one open request.
If you send `YES` with no ID, it answers your latest open request.

The bot replies with one of these:

```
Confirmed MED-123456. The customer has your address and phone number.
```
```
Declined MED-123456. The customer has been told.
```
```
No pending reservation found.
```
This means there is no open request to answer.
```
Reservation MED-123456 is no longer pending (expired or already answered).
```
This means it is too late. The request expired, or you already answered it.

## Updating stock by WhatsApp

Send one message per medicine, from your shop number:

```
STOCK Crocin YES
```
Crocin is in stock.

```
STOCK Crocin NO
```
Crocin is out of stock.

```
STOCK Telma 40 25
```
You have 25 units of Telma 40.

```
STOCK Crocin 0
```
Zero means out of stock.

```
HELP
```
Shows the list of commands.

The bot replies:

```
Stock updated: Crocin in stock.
Stock updated: Telma 40 quantity 25.
Stock updated: Crocin out of stock.
```

If you see this, the name did not match a medicine:

```
Medicine not recognised. Try the brand or generic name, or HELP.
```

Try the other name: brand name or generic name. If it still fails, send the name to your HealthOS contact.

## Uploading a stock list (CSV)

If you have many medicines, you can send one file instead of many messages.
The file is a CSV. A CSV is a plain spreadsheet file. Your billing software may be able to export one.

Rules:

- One row per medicine: `medicine,stock`
- The first row can be the header `medicine,stock`. It is optional.
- Stock can be `YES`, `NO`, or a number.
- Maximum 5000 rows.
- Medicine names must not have commas.

Example:

```
medicine,stock
Telma 40,25
Crocin,YES
Azee 500,NO
```

Send the file to your HealthOS contact. HealthOS uploads it for you.
You get a list back. It shows the rows we could not use, with the line number and the reason.
Fix those rows and send them again.

## Pro plan: your demand report

On the Pro plan, send `REPORT`. You get:

- how many reservation requests you got in the last 30 days, and how many you confirmed;
- which medicines people near you searched for that you did not have in stock.

Use it to decide what to restock. On the Basic plan, `REPORT` tells you how to upgrade.
Ask your HealthOS contact to move you to Pro.

## Customers in their own language

Customers can chat in 11 Indian languages, and send voice notes.
Messages to your shop stay in English, with simple commands (`YES`, `NO`, `STOCK`, `REPORT`).

## Prescriptions and your responsibility

- Customers are told to bring a valid prescription for prescription-only medicines.
- After you say YES, the customer may send a photo of their prescription. You get a link.
  - The link opens **once**. Tap "View prescription" only when you are ready to read it.
  - The link stops working after 2 hours.
  - Ask the customer for the original paper at pickup. The photo is only a preview.
- The customer pays you at your counter. HealthOS never takes money and never sells medicines.
- You must still check the prescription at your counter before you hand over the medicine.
- This check is your legal duty as a pharmacy.
- HealthOS does not check prescriptions and does not dispense medicines.
- Keep your own licence and records up to date.

## Troubleshooting

**The bot does not answer me. Or it answers the wrong thing.**
Check that you are messaging from the number you gave HealthOS.
Messages from any other number are treated as customer messages.
If the number is wrong, tell your HealthOS contact the correct number.

**"Medicine not recognised"**
Try the brand name, then the generic name. Send `HELP` to see the commands.
If it still fails, send the name to your HealthOS contact.

**I missed a request.**
Requests expire after 15 minutes. The customer is told the request has expired.
Keep WhatsApp notifications on. Check your chat often during shop hours.
If you miss requests often, tell your HealthOS contact. We will check the set-up with you.

**I want to stop.**
Tell your HealthOS contact. Your shop stops showing in customer searches when your paid period ends.
Please tell us why you are stopping. It helps us improve the service.

**A customer says the stock was wrong.**
Update the stock right away. Send `STOCK <medicine> NO` if it is gone.
Tell your HealthOS contact if it happens again.

**Who do I contact?**
Your HealthOS contact. Keep their number saved in your phone.
