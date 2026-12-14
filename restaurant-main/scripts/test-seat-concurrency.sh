#!/usr/bin/env bash
set -euo pipefail
: "${DATABASE_URL:?Set DATABASE_URL for a disposable test database}"
: "${TEST_TABLE_ID:?Choose an available table on the disposable test database}"
[[ "$TEST_TABLE_ID" =~ ^[1-9][0-9]*$ ]] || exit 2
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v test_table="$TEST_TABLE_ID" -qAt >"$scratch/first" 2>"$scratch/first.err" <<'SQL' &
BEGIN;
SET LOCAL ROLE anon;
SELECT public.check_in_customer(:test_table,'DEMO concurrent A','0000000000',NULL,NULL,ARRAY[1]) IS NOT NULL;
SELECT pg_sleep(5);
COMMIT;
SQL
first=$!
sleep 1
set +e
psql "$DATABASE_URL" -X -v ON_ERROR_STOP=1 -v VERBOSITY=verbose -v test_table="$TEST_TABLE_ID" -qAt >"$scratch/second" 2>"$scratch/second.err" <<'SQL'
BEGIN;
SET LOCAL ROLE anon;
SELECT public.check_in_customer(:test_table,'DEMO concurrent B','0000000000',NULL,NULL,ARRAY[2]) IS NOT NULL;
COMMIT;
SQL
second_status=$?
wait "$first"
first_status=$?
set -e
if [[ "$first_status" -ne 0 || "$second_status" -eq 0 ]] || ! grep -q 'PT409' "$scratch/second.err"; then
  printf '%s\n' 'Failed: expected one committed check-in and one table conflict.'
  exit 1
fi
printf '%s\n' 'Passed: one table hold committed and the concurrent check-in received PT409.'
