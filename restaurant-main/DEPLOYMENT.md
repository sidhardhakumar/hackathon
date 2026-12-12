# Spicy Spoon deployment

## Supabase database and Auth

- Back up an existing database before the rollout and test the restore in staging. On providers without automatic backups, run a secure logical backup using `pg_dump` or the Supabase CLI and protect it with restricted storage. Keep access tokens, customer data and the encrypted vault out of demo exports.
- Provision an admin in Authentication and run `supabase/manual/grant_admin.sql`. Use the chef role for kitchen staff. Disable public email signup for a staff-only Auth tenant and set the Auth Site URL to the HTTPS frontend.
- On upgrades, use a replacement admin at a distinct address before migrating. The privileges migration disables the retired `admin@restaurant.com` login if present.
- Apply every unapplied migration in filename order. The first new migration is `20261211060000_application_privileges.sql`. The current last migration is `20261211140000_api_and_realtime_projection.sql`. Do not modify migration history.
- Enable pg_cron and apply `supabase/manual/schedule_hold_expiry.sql`. To change the ten-minute setting, update `private_security.booking_settings.hold_minutes` as database owner. Existing hold deadlines remain fixed. Expiry skips captures or gateway attempts that still require reconciliation. A held table can be released by **Done** after service and full payment, or by authorized cancellation when no payment can settle.
- Confirm the `supabase_realtime` publication includes orders and tables and that authenticated staff can receive changes. Customer bills and tracking also have polling fallback.

## HTTPS static frontend

- In Vercel or Netlify, build using `npm ci && npm run build`, publish `dist`, and configure the HTTPS domain. Set `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` (public key only) and `VITE_SITE_URL` (public HTTPS origin for QR codes).
- Vercel uses `vercel.json`. Netlify uses `public/_redirects` and `public/_headers`. Test redirects to HTTPS, the SPA fallback on direct visits to each route and the production response headers.
- The Razorpay additions to the policy allow the exact Checkout script and API iframe origins. Check actual iframe and UPI behavior in TEST mode on both hosting platforms before inviting customers.
- Configure the restaurant's real contact details, photos and menu. Do not run the demo script against production data.

## Razorpay TEST configuration

Apply the application privilege and Razorpay migrations on a disposable Supabase project before exposing Checkout. Use Supabase CLI secrets or the Edge Functions dashboard to set `RAZORPAY_KEY_ID` (must be a test key), `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` and `APP_ORIGIN` (the frontend origin including scheme, with no trailing slash). Supabase supplies the Edge URL and service role secret. Keep the secret values out of the frontend and deployment output.

Deploy `create-payment-order`, `verify-payment` and `razorpay-webhook`. Their Supabase gateway JWT checks are disabled in config because token-based guests and Razorpay do not have staff sessions. Create validates the order access token, verify requires the Razorpay checkout signature, and the webhook validates the raw-body HMAC. The gateway lookup confirms INR, capture state and amount.

In Razorpay TEST mode, enable automatic capture and send payment.captured, payment.failed and refund.processed to `https://<project-ref>.supabase.co/functions/v1/razorpay-webhook`. Use Razorpay-provided test payment instruments only. Test UPI, payment failure followed by a retry, a browser reload before verification returns, duplicate webhook delivery, partial and full refunds initiated in the Razorpay Dashboard, and print the receipt. Exercise both Vercel and Netlify with their production headers.

If creating a Razorpay order times out after reservation, the app preserves the receipt and refuses to create a second gateway order. An operator must locate that receipt in the Razorpay Dashboard, verify its amount and INR, and use the privileged link RPC to associate the existing gateway order. Keep the reservation until the provider confirms what happened. Staff cash and cancellation are blocked while an online reservation can still settle. No live tests or hosted rollout have been performed.

## WhatsApp and admin insights

- Deploy `send-admin-notification` and `admin-ai-insights` alongside the payment functions. Set `APP_ORIGIN` to the permitted frontend origin. These two functions validate Supabase Auth sessions and the database admin role. The notification cron route uses a separate signed, timestamped request.
- Set `WHATSAPP_PROVIDER=stub` to log outcomes without sending messages. For WhatsApp Cloud API, set `WHATSAPP_PROVIDER=whatsapp`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_ACCESS_TOKEN` and `WHATSAPP_GRAPH_VERSION` as Edge secrets. Approve English templates named `spicy_spoon_<event>` for the seven outbox event types, each with one body parameter. Template approval can take days. Confirm recipient consent and set the international recipient number in Admin.
- For automatic delivery and daily summaries, enable pg_cron and pg_net. Store the worker URL in Vault as `spicy_notification_url` and a generated secret as `spicy_notification_cron`. Set the same secret in Edge as `NOTIFICATION_CRON_SECRET`, then apply `supabase/manual/schedule_admin_notifications.sql`. Verify the request signature against actual pg_net serialization. The daily schedule assumes UTC and runs at 22:00 IST.
- The worker makes up to three delivery attempts. A provider timeout is ambiguous and can cause duplicate delivery. Verify outcomes through the outbox/log and provider. Destination numbers, tokens and provider responses are not written to notification_log.
- Set `GEMINI_API_KEY` as an Edge secret to enable Gemini recommendations. Without it the insight endpoint still uses database metrics and rule-based recommendations. Revoke or rotate any Gemini key previously included in a browser build.

## Verify before launch

Run `npm ci && npm run typecheck && npm run lint && npm run build && npm run check:i18n`. For each file in `supabase/tests/*.sql`, run `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f <file>` on a fresh test database. Verify scheduling, actual Auth sessions, Realtime, provider webhooks, Key/Vault setup, receipt printing and browser headers in staging. For the concurrency and latency checks, see [load tests](load-tests/README.md). Track remaining integration work in [PROGRESS.md](PROGRESS.md).

Known limits include manual reconciliation after an ambiguous payment order creation, and no replacement checkout for a previously captured and refunded split. Refunds are initiated in the Razorpay Dashboard. Historical recorded payments use the timestamp of their transaction where present. Voiding production permissions or enabling provider secrets requires the specific service accounts.

### Local browser smoke test

Install playwright-core as a local test-only dependency and have a Chromium executable available. Build a separate preview with `VITE_SUPABASE_URL=https://spicy-demo.supabase.co VITE_SUPABASE_ANON_KEY=DEMO-public-only npm run build`, then run `npm run preview -- --port 4173`. In another terminal run `SPICY_CHROMIUM_PATH=/path/to/chromium node scripts/browser-smoke.mjs`. The test intercepts the DEMO origin. It checks Bill, split setup, Track Order and table selection at 360, 768 and 1280px, plus Admin dashboard polling and visibility behavior. Use `SPICY_PLAYWRIGHT_MODULE` to point to playwright-core in a separate tool installation if needed.

### CLI commands for a linked staging project

From the source directory, with credentials already configured in the Supabase CLI:

```sh
supabase link --project-ref <staging-project-ref>
supabase db push
supabase secrets set --env-file .env.edge
supabase functions deploy create-payment-order
supabase functions deploy verify-payment
supabase functions deploy razorpay-webhook
supabase functions deploy send-admin-notification
supabase functions deploy admin-ai-insights
```

Create the ignored .env.edge file locally using the secrets named above. Use the dashboard to enable extensions and apply the two manual scheduling scripts. Draft the checkout and review smoke tests with clearly labeled DEMO inputs.

## Production checkout

Keep staging and production in separate Supabase projects and Razorpay modes. Do not switch a database containing TEST payment attempts to live credentials. Update or remove seeded catalog/contact details and exclude DEMO feedback from production operations. Confirm production data, roles and cron schedules on the intended Supabase project.

After Razorpay activates live payments on your account, set Edge secrets `RAZORPAY_MODE=live`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET` and `APP_ORIGIN` in production. Set `VITE_RAZORPAY_MODE=live` on the production frontend and rebuild. The mode flag is public; keys and webhook secrets stay in Edge. The checkout rejects mismatched frontend/Edge modes and mismatched key ID prefixes before reserving a gateway order.

Set up the webhook and automatic capture in Razorpay Live mode, verify delivery, and confirm order, capture, duplicate delivery and refund reconciliation with an operator-authorized live transaction before enabling public checkout. Keep provider credentials in their service consoles or the Supabase secrets store. Live activation, payment verification, provider delivery and deployment require account access and have not been verified locally.
