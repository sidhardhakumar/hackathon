# Staging performance checks

Run against a disposable Supabase project connected to a dedicated Razorpay TEST account. Install k6 and use environment variables SUPABASE_URL, SUPABASE_ANON_KEY, ADMIN_JWT and FIXTURE_FILE. ADMIN_JWT is a short-lived session for the staging admin. Keep the fixture JSON file outside git and populate it exclusively from staged DEMO actions.

The fixture file is an array. Each entry has kind and the fields below.

| Kind | Fields |
| --- | --- |
| track | order_id, token |
| order | table_id, menu_item_id, hold_token from a fresh check-in |
| payment | order_id, token for an unpaid bill with no payment attempt |

Run from the repository root.

```sh
k6 run load-tests/restaurant.js
ALLOW_TEST_WRITES=yes k6 run load-tests/restaurant.js
psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f load-tests/explain.sql
```

The first run holds 500 read VUs with the traffic mix in the script. The second adds one order VU and one payment-create VU. Each write consumes a unique fixture. Refresh the fixture file before a write rerun. Use enough unique write fixtures before interpreting a write percentile. The payment-create latency includes Razorpay's round trip. CLI and debug output must exclude request headers and bodies.

Customer tracking uses polling and staff/admin screens use coalesced Realtime signals. Supabase Free allows at most 200 simultaneous Realtime connections and 100 messages per second, so 500 Realtime clients exceed the Free limit. The load target is for mixed traffic. CPU, connection pool, query time, egress and Edge quotas also need verifying on the intended plan. The Edge functions use the Supabase HTTPS Data API and open no direct database sessions. For any future direct PostgreSQL Edge workload use the transaction pooler.

See the [Supabase Realtime limits](https://supabase.com/docs/guides/realtime/limits) for current plan ceilings.

Hosted load results, plan-specific saturation and p95 under 500 simultaneous users are UNVERIFIED.

Run the two-session booking check on a clean table with `TEST_TABLE_ID=10 bash scripts/test-seat-concurrency.sh` and the disposable DATABASE_URL in the environment. The winning DEMO booking is retained until expiry.
