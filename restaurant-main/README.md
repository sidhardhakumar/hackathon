# Spicy Spoon

Spicy Spoon is a static React and Supabase application for restaurant QR check-in, live kitchen orders and billing. See [Architecture](docs/ARCHITECTURE.md) for design assumptions, [Progress](PROGRESS.md) for verification status and [Deployment](DEPLOYMENT.md) for setup.

## Local development

1. Create a disposable Supabase project. Apply the migrations in timestamp order. Configure staff in Supabase Auth, following the deployment guide.
2. Copy `.env.example` to `.env` and set the public project URL and public anon key. Keep provider secrets outside Vite.
3. Run `npm ci` and `npm run dev`. Run `npm run check:i18n` for dictionary parity.

## Demo walkthrough

1. Open `/checkin` or scan a QR from `/tables`. Check in as **DEMO Guest** using staging-only contact data. The table has a ten-minute unpaid hold by default.
2. Add a menu item, confirm the table and place the order. Open the bill from TrackOrder.
3. Show an equal or custom split or use **Pay now · TEST** on an unsplit bill. In Razorpay TEST Checkout, choose TEST UPI and use `success@razorpay` for the success path or `failure@razorpay` for the failure path if that payment method is available to the test account. Use the provider's published test instruments for other methods. Keep real payment data out of the demo.
4. Watch the order progress in `/chef`. The staff **Done** action is enabled for a served, fully paid order. It releases the table.
5. Use **Feedback and complaints** on the paid bill. Submit a clearly labelled DEMO message, reply in the Admin Feedback tab and reload the customer feedback page to see the reply.
6. With the notification provider set to stub, ask for the daily report in Admin. Confirm a stub result in notification_log. No WhatsApp message is sent by the stub.
7. Run admin insights. With fewer than three paid orders in the requested period the result is **Not enough data**. Seed testimonials displayed by the SPA carry a DEMO label. Use a separate staging database to keep DEMO orders and collections out of production.

The gateway credential values must come from your dedicated Razorpay test account. The repository contains no hosted credentials.
