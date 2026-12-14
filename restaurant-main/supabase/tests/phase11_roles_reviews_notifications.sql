BEGIN;
SET LOCAL search_path = public, extensions;
INSERT INTO auth.users(id) VALUES ('00000000-0000-4000-a000-000000000001'),
  ('00000000-0000-4000-a000-000000000002'),('00000000-0000-4000-a000-000000000003');
INSERT INTO public.staff(user_id,role) VALUES ('00000000-0000-4000-a000-000000000001','chef'),
  ('00000000-0000-4000-a000-000000000003','admin');

SELECT set_config('request.jwt.claim.sub','00000000-0000-4000-a000-000000000002',true);
SET LOCAL ROLE authenticated;
DO $$
BEGIN
  IF public.is_staff() OR public.is_admin() OR has_column_privilege('public.orders','access_token_hash','SELECT')
    OR has_table_privilege('public.checkins','SELECT')
    OR has_table_privilege('public.reviews','INSERT') THEN RAISE EXCEPTION 'Customer privilege leak'; END IF;
  BEGIN
    PERFORM public.get_admin_dashboard();
    RAISE EXCEPTION 'Customer can view dashboard metrics' USING ERRCODE='XX000';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.get_admin_insight_data(30);
    RAISE EXCEPTION 'Customer can read admin insights' USING ERRCODE='XX000';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$$;
RESET ROLE;
DO $$
DECLARE
  v_order uuid;
  v_review uuid;
  v_job jsonb;
  v_case jsonb;
  v_token text := repeat('a',64);
BEGIN
  INSERT INTO public.orders(table_id,customer_name,subtotal,gst,grand_total,invoice_number,access_token_hash)
  VALUES(1,'DEMO',100,5,105,'DEMO-FEEDBACK',encode(digest(v_token::bytea,'sha256'),'hex'))
  RETURNING id INTO v_order;
  BEGIN
    PERFORM public.submit_feedback(v_order,v_token,1,'Unpaid DEMO feedback','Complaint');
    RAISE EXCEPTION 'Unpaid review accepted' USING ERRCODE='XX000';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-a000-000000000001',true);
  PERFORM public.pay_order(v_order,'cash');
  PERFORM public.submit_feedback(v_order,v_token,1,'DEMO guest''s order was delayed','Complaint');
  v_review := (SELECT id FROM public.reviews WHERE order_id=v_order AND severe);
  IF v_review IS NULL THEN RAISE EXCEPTION 'Severe complaint not recorded'; END IF;
  BEGIN
    PERFORM public.submit_feedback(v_order,v_token,5,'DEMO second review','Feedback');
    RAISE EXCEPTION 'Duplicate review accepted' USING ERRCODE='XX000';
  EXCEPTION WHEN SQLSTATE 'PT409' THEN NULL;
  END;
  BEGIN
    PERFORM public.reply_to_feedback(v_review,'DEMO unauthorized reply');
    RAISE EXCEPTION 'Chef can reply to feedback' USING ERRCODE='XX000';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  IF public.get_public_reviews()::text LIKE '%DEMO guest%'
    OR public.get_public_reviews()::text LIKE '%order_id%' THEN
    RAISE EXCEPTION 'Public review contains private data';
  END IF;
  PERFORM set_config('request.jwt.claim.sub','00000000-0000-4000-a000-000000000003',true);
  PERFORM public.reply_to_feedback(v_review,'DEMO private reply');
  IF public.get_my_feedback(v_order,v_token)->>'admin_reply' IS DISTINCT FROM 'DEMO private reply'
    OR NOT EXISTS (SELECT 1 FROM public.admin_audit_logs WHERE action='reply_to_feedback') THEN
    RAISE EXCEPTION 'Review reply or audit missing';
  END IF;
  v_case := public.get_admin_dashboard();
  IF (v_case->>'today_collections')::numeric<>105 OR (v_case->>'complaint_count')::int<>1
    OR v_case::text LIKE '%access_token_hash%' THEN RAISE EXCEPTION 'Dashboard metrics invalid'; END IF;
  PERFORM public.begin_admin_insight(30);
  IF (public.get_admin_insight_data(30)->>'orders')::int<>1 THEN RAISE EXCEPTION 'Insight input invalid'; END IF;
  PERFORM public.queue_admin_summary();
  v_job := public.claim_admin_notifications()->0;
  IF v_job IS NULL THEN RAISE EXCEPTION 'No notification was queued'; END IF;
  PERFORM public.finish_admin_notification((v_job->>'id')::uuid,(v_job->>'lease')::uuid,'stub',true);
  IF NOT EXISTS (SELECT 1 FROM public.notification_log WHERE result='stub') THEN
    RAISE EXCEPTION 'Stub did not leave a notification log';
  END IF;
END;
$$;
ROLLBACK;
