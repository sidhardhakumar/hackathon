# Final verification

The source and prebuilt dist connect to the new hosted Supabase project in the unitech organization. All 21 migrations are installed. The package uses a browser-publishable key and leaves checkout in TEST mode.

| Scope | Result |
| --- | --- |
| Frontend checks | TypeScript, production build, and 156 translation keys passed. ESLint had zero errors and five existing Fast Refresh warnings. |
| Hosted Supabase | Public reads of categories, menu items, and tables returned 200. Table 1 seat-status RPC returned 200. Guest reads of orders, order items, check-ins, payment transactions, and expenses were denied. |
| Hosted data in browser | Menu rendering, adding to cart, checkout disabled without check-in, table selection, and seat-status lookup passed with the connected build. Browser requests were relayed to the actual hosted API using a TLS-validating test harness. The direct headless browser run timed out loading menu data. Production host-to-API browser behavior is still unverified. |
| Local PostgreSQL | A clean 21-migration application passed five SQL suites covering privileges, payments, splits, order lifecycle, reviews, and notification logging. Concurrent check-ins returned one success and one conflict. Duplicate checkout was denied and an unpaid hold expired. |
| Chromium with fixtures | Bill, Track Order, Select Table, and Admin Overview passed at 360, 768, and 1280px. Equal split setup and admin refresh, hidden-tab pause and visible refresh passed. |
| Edge source | All five functions type-checked, and both Razorpay HMAC and mode/key tests passed. |
| Edge live service | All five deployed endpoint probes returned HTTP 404. Checkout, payment verification, webhooks, AI insights, and WhatsApp are not verified on hosted Supabase. |
| Other pending work | Frontend hosting, actual staff sign-in, production Realtime and cron, receipt printing, and 500-user load testing remain unverified. |

To run locally with the connected public settings, extract the source and run `npm ci` and `npm run dev`. The bundled dist directory can be served by a static host with SPA rewrites. Follow DEPLOYMENT.md for hosting and service configuration.
