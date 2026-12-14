# Spicy Spoon architecture

## Current state

The supplied ZIP is a Vite React 18 and TypeScript SPA with Tailwind, React Router 7, Framer Motion and the @ alias. Vercel and Netlify serve static assets and route deep links to the SPA. The browser uses Supabase Auth, PostgREST and Realtime.

- Cart calls place_order_secure, which calls place_order. Postgres prices menu items and calculates GST. TrackOrder and Bill use get_order_details with a per-order bearer token. Preserve the token contract and keep it out of telemetry.
- QR check-in uses check_in_customer and get_table_seat_status. The last historical migration serializes check-ins by locking the table row. The check-in lifecycle currently has no verified-payment hold expiry.
- Staff membership and role helpers are backed by staff. ChefDashboard uses get_chef_kitchen_state and advance_order_status for FIFO service. AdminDashboard also has menu, table, payments, security and AI workflows.
- The security migration stores protected check-in and transaction data with pgcrypto and supports a client-side encrypted vault. Keep private key material isolated.
- pay_order records staff-entered payments. There is no Razorpay capture reconciliation, refund processing or split ledger.
- Reviews can be submitted through Help and displayed on Landing. Historic migrations seed sample reviews. Complaints are filtered from public reads, but paid-order ownership and audited replies are missing.
- The existing analytics RPC aggregates operations and expenses. The AI tab also has browser-side Gemini and a WhatsApp share link. Neither provides the intended Edge trust boundary.
- Translation and theme contexts already exist. Several existing UI strings are hardcoded.
- The supplied historical admin bootstrap migration is already a no-op. The original deployment notes identify the retired bootstrap login. The new migration disables that exact login on upgrades where it exists.

## Intended design

- Keep Postgres authoritative for orders, cash, payment allocation, table holds, audit and statistics. API roles use narrow grants and RLS. Staff and admin authorization remains inside RPCs.
- Razorpay Edge Functions reserve payment attempts in Postgres, validate checkout signatures and raw webhook signatures, and reconcile actual gateway amounts and capture status in the same transaction as payment allocation. Use integer paise and immutable receipt identifiers. Treat timeouts as ambiguous until reconciled.
- Serialize split allocation and table transitions on an order/table row with a documented lock order. Retain independent gateway attempt and allocation state. Refunds change the remaining balance through the ledger.
- Realtime signals trigger coalesced reads. Admin polling runs every 30 seconds in visible tabs. Customers fetch status using their existing order token.
- Send notifications from a durable outbox. Provider failures and retries stay outside checkout transactions. AI uses admin-scoped aggregates, cites the data period and has no financial write path.

## Assumptions

- Tables are the bookable unit. Existing seat selection remains a party layout feature. The target hold defaults to 10 minutes and is configurable.
- GST remains 5 percent and payment currency is INR only.
- Existing token-bearing customers retain access to their orders. Staff cash payments remain available and audited.
- This work uses the attached source snapshot. No Supabase project, Razorpay test account or hosting target was supplied.
- Apply new migrations in order after 20261211050000. Test in a disposable database before any production rollout.

## Phase 1 operations

The new privileges migration keeps the historical migrations byte-for-byte. Public reads are limited to menu, table and public feedback policies. Customer writes use the order, check-in and feedback RPCs. Staff-only RPCs handle kitchen and payment operations. The admin role additionally manages catalog, sees private transactions and check-ins, and can run analytics. Direct reads for authenticated staff and admins remain subject to the existing row policies. Private rate tables have no customer grants.

The original deployment notes identify the retired admin bootstrap account as `admin@restaurant.com`. The migration disables the exact address case-insensitively, clears its password, removes staff privileges and revokes sessions and refresh tokens. Before applying to an existing project, provision a replacement admin under a distinct account. For another confirmed legacy UUID, use the owner-only helper `private_security.disable_legacy_admin(uuid)`. No hosted project has been inspected or modified.

The database budgets count committed order/check-in writes per table and feedback writes across the restaurant in fixed minute windows. The admin analytics budget is per user. These are write/aggregation caps. Malformed requests that roll back do not consume the budget, and this does not limit direct calls to Gemini with a previously exposed key. The Edge migration must replace browser Gemini and the operator should rotate that key if it was shipped.

Apply to a disposable Supabase project, then run `psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f supabase/tests/phase1_privileges.sql` from a secure terminal. The embedded PostgreSQL test used minimal Auth and ACL fixtures, so also smoke test actual Auth roles and the PostgREST and Realtime paths before rollout.
