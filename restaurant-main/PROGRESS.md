# Spicy Spoon progress

This continuation uses the attached source snapshot. No hosted project, provider account, or production credentials were available. The first new migration is 20261211060000 and historical migrations were preserved.

| Phase | Implementation | Verification and open items |
| --- | --- | --- |
| Analysis | docs/ARCHITECTURE.md records current routes/RPCs, gaps and assumptions. | Reviewed the original schema, RLS, deployment notes and frontend call sites. |
| 1. Security | Privileges migration, retired admin remediation, protective grants, private per-scope budgets, data projection and Phase 1 role test. | Local PostgreSQL passed anonymous write/read denial and RPC allowlist, customer escalation denial, and a seeded retired-admin upgrade. Existing project RLS, Auth and operational JWT/session behavior are UNVERIFIED. Provision a distinct admin before migration if upgrading. |
| 2. Payments | Razorpay TEST create, verify and signed raw webhook; deterministic DB reservation, capture and refund reconciliation, staff cash, receipt and Checkout headers. | SQL fixtures passed token, amount, retry, failure, duplicates and refund checks. HMAC acceptance and tampering rejection passed. Razorpay TEST checkout, hosted headers, live delivery and receipt printing are UNVERIFIED. Refunds are started in the provider dashboard. |
| 3. Split billing | Split and payment ledger tables, equal/custom split, independent reservation keys, locking, balance and contributions, customer Realtime invalidations plus polling. | PostgreSQL passed invalid sum, rejected amount mismatch, duplicate allocation, partial balance and final payment. Browser split control uses DEMO fixtures. Hosted Realtime is UNVERIFIED. Cash is retained for unsplit bills. A refunded split requires operator intervention before taking another payment. |
| 4. Orders and seats | Table holds, token-bound checkout, expiry, append-only status history, FIFO RPC row lock, served-and-fully-paid Done, availability UI. | Two native PostgreSQL sessions attempted the same table: one succeeded and one got PT409. A second order on the same hold was denied. Expiry released an unpaid hold. Lifecycle SQL passed unpaid/unserved Done rejection and paid/served release. Enable pg_cron and install the hold schedule in staging. |
| 5. Dashboard | One operator-only aggregate RPC, verified ledger metrics, peak periods, popular items, feedback counts, live lists, 30-second polling and coalesced Realtime. | PostgreSQL aggregate assertions passed. A Chromium fixture passed 30-second polling, hidden-tab pause and refresh on visibility. Hosted project volume, Realtime delivery and dashboard p95 are UNVERIFIED. |
| 6. Reviews | One paid-order review or complaint, server validation, duplicate detection, severe flags, replies and admin audit. Public projection excludes identity and contact-like content. | SQL tests passed unpaid/duplicate rejection, chef reply denial, public projection, severe flag and customer reply retrieval. Direct public complaint access is denied. |
| 7. WhatsApp | Admin Cloud API/stub provider, durable queue, seven event types, capped retries and cron SQL. | PostgreSQL stub log and Deno type checks passed. Meta template approval, worker scheduling, pg_net signature serialization and provider delivery are UNVERIFIED. |
| 8. AI | Admin Edge analytics, read-only aggregated dataset RPC, per-admin request cap, audited requests and constrained recommendation codes. Gemini removed from browser. | PostgreSQL admin data and role checks passed. Edge type check passed. Gemini external inference and hosted session checks are UNVERIFIED. Rotate any old browser key. |
| 9. i18n | New controls use the existing dictionaries, English remains default, language is persisted and reflected in the document. Key parity script added. | All 154 keys match across languages. Chromium layout checks passed at 360, 768 and 1280px using DEMO fixtures. Telugu and Hindi need native review. Some legacy screens still contain historical hardcoded English. |
| 10. Performance | Hot indexes, bounded order payload, rate-limited Realtime subscriptions, admin and chef code splitting, EXPLAIN and k6 scripts. | On 5,000 synthetic PostgreSQL orders the recent-order top-100 index plan took 0.042 ms and the FIFO top-100 index plan took 0.030 ms. These are database plan timings. Hosted throughput and 500-user p95 are UNVERIFIED. Supabase Free's Realtime connection ceiling is 200. See load-tests/README.md. |
| 11. Testing and audit | SQL files, two-session test, Deno HMAC vector test, browser smoke test, frontend secret scan and build checks. | Five SQL files passed on native PostgreSQL with Supabase-like Auth/API fixtures. npm ci, typecheck, lint, build and dictionary parity passed locally. The production bundle secret-marker scan passed. Runtime npm audit found three high findings before the targeted React Router and ws lockfile update and zero after. Lint retains five Fast Refresh warnings and Vite warns about the main chunk size. Provider/Auth end-to-end and full hosted security testing are UNVERIFIED. |
| 12. Deployment | Vercel and Netlify SPA settings, HTTPS headers, SEO meta tags, DEPLOYMENT.md and README demo walkthrough. | Build output and Vercel configuration checked locally. No site, secrets, webhook, cron or production migration was deployed. Follow DEPLOYMENT.md for actual staging setup. |

## Booking/payment exception handling

- Gateway timeouts preserve the reservation and the same receipt/idempotency key. A second gateway order is blocked until an operator reconciles the first. A reserved or partially paid table remains booked while a payment may settle.
- Staff can complete an order only after kitchen service and full payment. Completion is idempotent. Expiry releases only unpaid, unconfirmed bookings with no gateway attempts.
- SQL tests create transaction-rolled-back DEMO fixtures. Browser tests intercept the DEMO Supabase URL and use no hosted credentials. The separate concurrency check commits the winning DEMO hold in the disposable test database.

## Frontend loading follow-up

Public routes beyond the landing page load on demand. The hero requests a viewport-sized image at high priority. Below-the-fold imagery loads lazily, public reviews fetch near their section, and Google Fonts starts from HTML with preconnections.

The entry JavaScript measured 618,334 bytes before and 510,290 bytes after (180,512 to 155,051 bytes when gzipped). These are production build sizes, not page load timings. Local Chromium verified the 360px hero source, deferred review fetch and lazy menu navigation. Bill, Track Order, Select Table and Admin smoke checks also passed. Hosted page load times remain unverified.

## Production checkout follow-up

Added explicit live-mode configuration and matching key ID validation with test mode as the default. Mode mismatches are rejected before payment reservation. Frontend typecheck, lint, build and 156 translation keys passed. All Edge entry points type-checked and both Razorpay Deno tests passed. Hosted production and real-money transactions remain UNVERIFIED. See DEPLOYMENT.md for account and environment setup.

## Connected Supabase project

Applied and verified 21 migrations on hosted Supabase project glydeukqpslschiglrgb. Public reads of categories, menu items and tables returned HTTP 200. A guest orders table read was denied (HTTP 401, SQLSTATE 42501). The connected package includes the project URL and browser-publishable key only. Edge Functions, staff setup, cron, Razorpay and frontend hosting remain pending.
