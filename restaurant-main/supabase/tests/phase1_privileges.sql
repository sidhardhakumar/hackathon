-- Run against a disposable, fully migrated Supabase database with psql -v ON_ERROR_STOP=1.
BEGIN;
SET LOCAL ROLE anon;
DO $$
DECLARE
  v_table text;
  v_statement text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'orders', 'order_items', 'checkins', 'staff', 'payment_transactions',
    'expenses', 'admin_audit_logs', 'admin_report_settings', 'security_keys',
    'kitchen_settings'
  ] LOOP
    FOREACH v_statement IN ARRAY ARRAY[
      format('SELECT * FROM public.%I LIMIT 1', v_table),
      format('DELETE FROM public.%I WHERE false', v_table),
      format('INSERT INTO public.%I DEFAULT VALUES', v_table)
    ] LOOP
      BEGIN
        EXECUTE v_statement;
        RAISE EXCEPTION 'Unexpected anonymous table access on %', v_table;
      EXCEPTION WHEN insufficient_privilege THEN
        NULL;
      END;
    END LOOP;
  END LOOP;
  IF has_function_privilege('public.pay_order(uuid,text,text,jsonb)', 'EXECUTE')
    OR has_function_privilege('public.is_admin()', 'EXECUTE')
    OR has_function_privilege('public.place_order(int,text,text,jsonb)', 'EXECUTE')
    OR has_function_privilege('public.get_admin_ai_analytics(integer)', 'EXECUTE')
    OR has_table_privilege('public.reviews', 'INSERT')
    OR NOT has_function_privilege('public.place_order_secure(int,text,text,jsonb,text)', 'EXECUTE')
    OR NOT has_function_privilege('public.get_order_details(uuid,text)', 'EXECUTE')
    OR NOT has_function_privilege('public.submit_feedback(uuid,text,integer,text,text)', 'EXECUTE') THEN
    RAISE EXCEPTION 'Unexpected RPC or review grants';
  END IF;
  PERFORM 1 FROM public.menu_items LIMIT 1;
  PERFORM public.get_public_reviews();
END;
$$;
ROLLBACK;
