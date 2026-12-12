-- Enable pg_cron in the Supabase dashboard before running as the database owner.
SELECT cron.schedule(
  'spicy-spoon-expire-table-holds',
  '* * * * *',
  $$ SELECT public.expire_table_holds(); $$
);
